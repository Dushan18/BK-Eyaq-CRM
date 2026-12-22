# Flujos principales

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 04 — Flujos principales |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Mensaje entrante hasta la respuesta saliente](#1-mensaje-entrante-hasta-la-respuesta-saliente)
2. [Samanta automática: propuesta, confirmación y solicitud de reserva](#2-samanta-automática-propuesta-confirmación-y-solicitud-de-reserva)
3. [Aprobación del propietario (M9)](#3-aprobación-del-propietario-m9)
4. [Solicitud de reserva desde la web (IMAP)](#4-solicitud-de-reserva-desde-la-web-imap)
5. [Envío saliente y estados de entrega](#5-envío-saliente-y-estados-de-entrega)
6. [Consulta de la carta por Samanta](#6-consulta-de-la-carta-por-samanta)
7. [Fotos de perfil](#7-fotos-de-perfil)
8. [Fotos del catálogo: subida y envío por Samanta](#8-fotos-del-catálogo-subida-y-envío-por-samanta)

El flujo de negocio central es el siguiente: un cliente escribe por WhatsApp, Messenger o Instagram
(o reserva en la web, cuyo aviso llega por correo); Samanta conversa y registra una **solicitud de
reserva**; la solicitud se envía al WhatsApp personal del **propietario**; el propietario acepta,
rechaza o propone un cambio; si acepta, se crea la **reserva** en el calendario y se avisa al
cliente. Samanta nunca confirma una reserva por sí misma.

## 1. Mensaje entrante hasta la respuesta saliente

### 1.1 Recepción del webhook

```mermaid
sequenceDiagram
  participant Meta
  participant WH as WhatsAppController / Service
  participant MS as MessagesService
  participant PG as PostgreSQL
  participant D as MessagingOutboxService
  participant Q as BullMQ
  participant P as MessageProcessorService
  participant OR as OwnerReplyService
  participant SA as SamantaAutoService
  Meta->>WH: POST /webhooks/whatsapp (firma)
  WH->>WH: parseSignedEvent + adapter.parse
  WH->>MS: ingestFromProvider(commands)
  MS->>PG: tx: cliente, conversación, Message RECEIVED + outbox PENDING
  WH->>PG: message_status_events (recibos)
  WH-->>Meta: 200 {received: true}
  D->>PG: cada 2 s: filas PENDING
  D->>Q: publish inbound-<messageId>
  Q->>P: process(messageId)
  P->>PG: tx: PROCESSED + outbox COMPLETED
  P->>OR: inboundProcessed (¿es el propietario?)
  P->>SA: inboundProcessed (si no lo es)
  SA->>PG: borrador AUTO SCHEDULED
```

*Figura 1. Recepción y procesamiento de un mensaje entrante.*

1. [WhatsAppController.receive](../../src/whatsapp/whatsapp.controller.ts) entrega a
   [WhatsAppService.receive](../../src/whatsapp/whatsapp.service.ts) el cuerpo sin procesar
   (`rawBody`) y la cabecera `x-hub-signature-256`.
2. `config.assertEnabled()` responde 503 si el canal está desactivado. `parseSignedEvent`
   ([meta-webhook.ts](../../src/messaging/meta-webhook.ts)) verifica el HMAC-SHA256 con
   `META_APP_SECRET` sobre los bytes originales y responde 403 si no coincide.
3. `WhatsAppAdapter.parse` produce `messages`, `statuses`, `rejected` (huellas SHA-256 de
   fragmentos inválidos) y `userIdChanges`. Los cambios de BSUID se aplican primero
   (`CustomersService.replaceWhatsAppUserId`).
4. `MessagesService.ingestFromProvider` invoca `ingestInboundMessage` por cada comando, en una
   transacción `Serializable` que también reintenta P2002:
   - Valida el comando (`validateInboundMessage`).
   - Si ya existe `(channel, externalMessageId)`, lo trata como duplicado; si la identidad no
     coincide, lo pone en cuarentena.
   - Localiza o crea el cliente (`findOrCreateByWhatsApp`, `findOrCreateByProviderIdentity` o
     `findOrCreateByContact`) y la conversación `(customerId, channel)`.
   - Incrementa `lastSequence` y crea el `Message` `RECEIVED` con su fila de outbox.
5. Un `BadRequestException` o un conflicto de identidad se registra en
   `messaging_webhook_rejections` (código `WHATSAPP_EVENT_INVALID`). Cualquier otro error se propaga
   y Meta reintenta el webhook.
6. Los recibos se guardan en `message_status_events` (`createMany` con `skipDuplicates`), se
   asignan nombres a los clientes nuevos (`recordContactNames`) y se responde 200.

Messenger e Instagram siguen el mismo esquema
([messenger.service.ts](../../src/messenger/messenger.service.ts),
[instagram.service.ts](../../src/instagram/instagram.service.ts)). Messenger añade la confirmación
de entrega por *watermark*; Instagram no procesa recibos.

### 1.2 Procesamiento en el worker de entrada

[MessageProcessorService.process](../../src/messaging/message-processor.service.ts):

1. Primera transacción: `SELECT … FOR UPDATE` del mensaje. Si ya está `PROCESSED` o `FAILED`,
   termina; si otro worker tiene el lease vigente, devuelve `busy`. Si no, lo marca `PROCESSING`
   con un `processingToken` y un lease de 60 s (`MESSAGE_LEASE_MS`), renovado cada 20 s.
2. `MessagePreparationService.prepare` valida el contenido; un mensaje vacío es un error terminal
   (`MESSAGE_INVALID`).
3. Segunda transacción, condicionada al mismo token: `PROCESSED`, outbox `COMPLETED` y, dentro de
   la misma transacción, `OwnerReplyBridge.handler.inboundProcessed`. Si devuelve `false` (no es el
   propietario), se invoca `AssistantBridge.handler.inboundProcessed`, que programa la respuesta de
   Samanta. Así, un reinicio no puede perder la respuesta programada.
4. Ante un error temporal, el mensaje vuelve a `RECEIVED` y el outbox a `PENDING` con espera
   exponencial (máximo 60 s). Tras 5 intentos (`MESSAGE_ATTEMPTS`) queda `FAILED` con
   `MESSAGE_ATTEMPTS_EXHAUSTED`.

La respuesta de Samanta se describe en la sección 2 y su envío en la sección 5.

## 2. Samanta automática: propuesta, confirmación y solicitud de reserva

### 2.1 Programación y generación

[SamantaAutoService](../../src/samanta/samanta-auto.service.ts):

1. **`schedule`** (dentro de la transacción del worker): bloquea la conversación. No programa nada
   si Samanta está en pausa, si el canal no figura en `SAMANTA_AUTO_CHANNELS` o si ya existe un
   texto entrante más reciente. Marca `STALE` los borradores `AUTO` `SCHEDULED` anteriores (una
   respuesta por ráfaga de mensajes) y crea uno nuevo con clave `auto-<messageId>` y
   `availableAt = ahora + SAMANTA_AUTO_DELAY_MS`.
2. **`runOnce`** (cada `SAMANTA_AUTO_POLL_MS`): marca `FAILED` los borradores `GENERATING`
   abandonados (`AI_GENERATION_EXPIRED`, con traspaso) y reclama hasta 20 borradores vencidos.
3. **`claim`** (transacción): descarta como `STALE` si hay pausa, canal desactivado o actividad
   posterior; aplica los límites (`AUTO_EXPIRED`, `AUTO_DAILY_LIMIT`, `AUTO_CONVERSATION_LIMIT`,
   con traspaso a una persona); comprueba la ventana (`AUTO_CANNOT_REPLY`); construye el contexto
   (`SamantaContextService.build`) y marca el borrador `GENERATING`. Si la concurrencia está al
   límite, lo deja para una pasada posterior.
4. **`answer`**: llama a `SamantaProvider.generate(context, 'auto')` fuera de toda transacción y
   registra el resultado con `finish`.
5. **`finish`** (transacción): sin respuesta del modelo → `FAILED` y traspaso; actividad nueva o
   pausa → `STALE`; `SAMANTA_AUTO_SEND=false` → `READY` (modo sombra). En otro caso aplica la acción
   de reserva (sección 2.2), encola el texto con clave `samanta-auto-<draftId>`, traspasa si
   `requiresHuman` y deja el borrador `APPROVED`. Si el canal rechaza el encolado, `FAILED` con
   `AUTO_SEND_REJECTED` y traspaso. Registra `SAMANTA_AUTO_REPLY`.

Un traspaso (`handOff`, [samanta-drafts.ts](../../src/samanta/samanta-drafts.ts)) pausa la
conversación con motivo `SAMANTA_HANDOFF` para que la atienda una persona. En el modo automático
pasa por `HandoffNoticeService.handOff`, que además avisa al propietario (sección 2.3).

### 2.2 Propuesta y confirmación

```mermaid
sequenceDiagram
  participant C as Cliente
  participant S as SamantaAutoService
  participant M as OpenAI
  participant R as SamantaReservationService
  participant PG as PostgreSQL
  C->>S: "Mesa para 4 el sábado a las 20:00"
  S->>M: contexto + historial
  M-->>S: reservation.action = PROPOSE
  S->>R: propose()
  R->>PG: valida fecha, personas, servicio, duplicados
  R-->>S: PROPOSED + texto fijo de resumen
  S->>PG: borrador APPROVED con reservationProposal, mensaje encolado
  C->>S: "Sí, confirmo"
  S->>M: contexto
  M-->>S: reservation.action = CONFIRM
  S->>R: confirm(baselineSequence)
  R->>PG: awaitingProposal: último saliente = resumen entregado
  R->>PG: vuelve a validar y crea ReservationRequest READY_TO_SEND
  R-->>S: CREATED + texto fijo "pendiente de aprobación"
```

*Figura 2. Propuesta y confirmación de una solicitud de reserva por Samanta.*

Reglas de [samanta-reservations.ts](../../src/samanta/samanta-reservations.ts):

- Solo se ejecuta la acción si el modelo no marcó `requiresHuman` y la acción no es `NONE`.
- **`propose`** valida (`check`): datos completos (`MISSING_DATA`), fecha y hora reales en la zona
  del restaurante (`INVALID_DATE`), fecha futura (`PAST_DATE`), número de personas
  (`INVALID_PEOPLE`), servicio existente en el catálogo visible (`UNKNOWN_SERVICE`) y ausencia de
  otra solicitud abierta del cliente para el mismo instante. El cliente recibe un **texto fijo**
  del backend; el resumen validado se guarda en `SamantaDraft.reservationProposal`.
- **`confirm`** solo es válido como respuesta a un resumen **entregado** (`SENT`, `DELIVERED` o
  `READ`), que debe ser el último mensaje saliente anterior al del cliente. Sin resumen pendiente:
  si en las últimas 24 h ya se registró una solicitud, se informa su estado (`ALREADY_REGISTERED` o
  `ALREADY_DECIDED`); si no, `NO_PROPOSAL` y traspaso.
- La confirmación vuelve a validar los datos. Un resumen de más de 24 h (`PROPOSAL_TTL_MS`) se
  envía de nuevo en lugar de aceptarse.
- La solicitud de reserva se crea a partir del resumen guardado, nunca del texto del modelo: código
  `RES-AAAA-NNNNNN`, `conversationId`, estado `READY_TO_SEND` y una nota `CRM:`. El borrador se
  vincula con `updateMany … where reservationRequestId: null`; si otra transacción lo vinculó antes,
  se lanza `SAMANTA_PROPOSAL_ALREADY_USED` y la transacción se revierte. El cliente pasa a
  `REQUESTED_RESERVATION`.
- Si la solicitud ya fue decidida, Samanta repite la decisión (`ALREADY_DECIDED`) en lugar de
  indicar que está pendiente; ante `MODIFICATION_REQUESTED` traspasa la conversación.

### 2.3 Aviso al propietario por traspaso

[HandoffNoticeService](../../src/owner-approval/handoff-notice.service.ts), con
`HANDOFF_NOTIFY_ENABLED=true`, dentro de la misma transacción del traspaso:

1. `handOff` hace el `updateMany … where isAssistantPaused = false` y devuelve el
   `assistantPausedAt` que fijó, o `null` si la conversación ya estaba pausada. Con `null` no se
   avisa: mientras siga pausada, ni los mensajes nuevos ni otro traspaso generan avisos.
2. `notify` abre `SAVEPOINT handoff_notice` y comprueba, solo con lecturas: `ownerWhatsappNumber`
   (`OWNER_NOT_CONFIGURED`, `OWNER_NUMBER_INVALID`), que el cliente no sea el propio propietario
   (`OWNER_CONVERSATION`), WhatsApp con plantillas (`WHATSAPP_DISABLED`) y el tope diario UTC
   (`HANDOFF_NOTIFY_DAILY_LIMIT`; cuenta los mensajes `handoff-*` de la conversación del
   propietario; `DAILY_LIMIT`).
3. Arma los 4 parámetros (`handoffNoticeParameters`): nombre del cliente (o «sin nombre»), canal,
   motivo (tabla 1) y último mensaje **entrante** (200 caracteres; «(imagen)», «(archivo)» o
   «(mensaje no compatible)» si no es texto). Cada parámetro va en una línea, sin tabulaciones ni
   espacios repetidos y nunca vacío (`templateParameter`).
4. Obtiene la conversación «Propietario» (`ownerConversation`, la misma de M9.1) y, con la clave
   `handoff-<conversationId>-<assistantPausedAt en base 36>`: si `assertCanReply` pasa (ventana de
   24 h del propietario abierta), encola un texto libre con el enlace
   `<HANDOFF_NOTIFY_PANEL_URL>/bandeja?c=<conversationId>`; si responde 409 (ventana cerrada),
   encola la plantilla `aviso_atencion_personal` con `urlButtonParameter = conversationId` (botón
   «Abrir conversación» de URL dinámica).
5. Libera el punto de guardado y registra `HANDOFF_NOTIFY_QUEUED` (`mode` `TEXT` o `TEMPLATE`). Si
   algo falla (incluido un rechazo del outbox o un error de base de datos), vuelve al punto de
   guardado, registra `HANDOFF_NOTIFY_SKIPPED` con `reason` y el traspaso continúa. Solo un
   conflicto de serialización se propaga, para que se reintente la transacción completa.

*Tabla 1. Motivos de traspaso y su texto ({{3}}).*

| Punto de traspaso | Código | Texto para el propietario |
|---|---|---|
| `requiresHuman` con `intent` `HUMAN` | `CUSTOMER_ASKED_PERSON` | El cliente pidió hablar con una persona |
| `requiresHuman` con `intent` `CANCELLATION` | `RESERVATION_CHANGE` | El cliente quiere cambiar o cancelar una reserva |
| `requiresHuman` con `intent` `RESERVATION`; resultado de reserva `NO_PROPOSAL` | `RESERVATION_HELP` | El cliente necesita ayuda con su reserva |
| Resultado `ALREADY_DECIDED` con cambio propuesto por el restaurante | `CHANGE_TO_COORDINATE` | Hay un cambio de reserva por coordinar con el cliente |
| `requiresHuman` con `intent` `GENERAL` u `OTHER` | `MISSING_INFORMATION` | Samanta no tenía la información para responder |
| Sin respuesta del modelo (`AI_*`), `AI_GENERATION_EXPIRED`, `AUTO_EXPIRED`, `AUTO_INTERNAL_ERROR`, `AI_CONTEXT_UNAVAILABLE` | `AUTO_REPLY_FAILED` | No se pudo generar la respuesta automática |
| `AUTO_SEND_REJECTED` | `REPLY_NOT_SENT` | No se pudo enviar la respuesta automática |
| `AUTO_DAILY_LIMIT` | `DAILY_LIMIT` | Samanta llegó a su límite diario de respuestas |
| `AUTO_CONVERSATION_LIMIT` | `CONVERSATION_LIMIT` | Samanta llegó a su límite de respuestas por hora en esta conversación |

No avisan: el modo sombra y los borradores manuales (marcan `requiresHuman` pero no pausan), las
pausas `MANUAL` y `OPERATOR_REPLIED`, y la pausa de M9.3 ante «Proponer cambio» (sección 3.3).

## 3. Aprobación del propietario (M9)

### 3.1 Envío al propietario (M9.1)

[OwnerApprovalService](../../src/owner-approval/owner-approval.service.ts), en cada pasada:

1. **`reconcile`**: para cada solicitud `SENT_TO_OWNER` o `WAITING_RESPONSE` cuyo mensaje al
   propietario cambió de estado, aplica `WAITING_RESPONSE` (mensaje `SENT`, `DELIVERED` o `READ`) o
   devuelve la solicitud a `READY_TO_SEND` (mensaje `FAILED` o `UNKNOWN`). En el segundo caso no se
   reenvía: la decide una persona desde el CRM. Cada cambio se registra con actor `SYSTEM`.
2. **`dispatch`**: requiere WhatsApp con plantillas habilitadas (`OWNER_APPROVAL_WHATSAPP_DISABLED`)
   y `ownerWhatsappNumber` y `approvalResponsibleId` configurados (`OWNER_APPROVAL_NOT_CONFIGURED`).
   Selecciona hasta 20 solicitudes con `pending()`: `READY_TO_SEND`, sin `ownerMessageId`, con
   fecha futura, número de personas, antigüedad inferior a `OWNER_APPROVAL_MAX_AGE_HOURS` y origen
   Samanta o web.
3. **`notify`** (transacción, solicitud bloqueada): obtiene o crea la conversación del propietario
   (`ownerConversation`, con Samanta en pausa `MANUAL`), encola la plantilla
   `aprobacion_reserva_propietario` con 8 parámetros (`ownerTemplate`) y clave
   `owner-approval-<requestId>`, y deja la solicitud en `SENT_TO_OWNER` con `ownerMessageId`.
   Registra `OWNER_APPROVAL_QUEUED`. Si falla, la solicitud se reintenta tras 10 min
   (`OWNER_APPROVAL_NOT_QUEUED`).

**Modo de texto temporal.** Con `OWNER_APPROVAL_TEXT_FALLBACK_ENABLED=true`, en lugar de la
plantilla se envía un texto (`ownerTextMessage`) con los mismos datos e instrucciones para responder
ACEPTO, RECHAZO o CAMBIO con «Responder», o la decisión seguida del código. Un texto libre solo
puede enviarse con la ventana de 24 h del propietario abierta: si está cerrada, `notify` devuelve
`WINDOW_CLOSED`, no marca nada, registra `OWNER_APPROVAL_WINDOW_CLOSED` y detiene la pasada hasta
que el propietario escriba.

### 3.2 Respuesta del propietario (M9.2)

```mermaid
sequenceDiagram
  participant O as Propietario (WhatsApp)
  participant P as MessageProcessorService
  participant R as OwnerReplyService
  participant RR as ReservationRequestsService
  participant N as CustomerNoticeService
  O->>P: botón «Aceptar» (context.id = wamid de la solicitud)
  P->>R: inboundProcessed(tx, mensaje)
  R->>R: remitente = ownerWhatsappNumber, readOwnerReply
  R->>RR: approveIn(tx, id, actor OWNER)
  RR-->>R: solicitud ACCEPTED + reserva CONFIRMED
  R->>N: decided(tx, id, ACCEPTED)
  N-->>R: aviso encolado o motivo
  R->>P: respuesta al propietario encolada (owner-reply-<id>)
```

*Figura 3. Procesamiento de la respuesta del propietario y aviso al cliente.*

[OwnerReplyService.inboundProcessed](../../src/owner-approval/owner-replies.service.ts) se ejecuta
dentro de la transacción del worker, antes de Samanta:

1. Solo actúa sobre mensajes de WhatsApp cuyo remitente (`recipientPhone`) es igual a
   `ownerWhatsappNumber`. En ese caso pausa a Samanta en esa conversación y devuelve `true`, de modo
   que Samanta no interviene.
2. `readOwnerReply` interpreta el texto (figura 4): un botón se reconoce por su etiqueta exacta
   (ACEPTAR, RECHAZAR, PROPONER CAMBIO). En un texto escrito, ACEPTAR, RECHAZAR, PROPONER CAMBIO y
   MODIFICAR se reconocen en cualquier posición; las formas breves ACEPTO, RECHAZO y CAMBIO solo
   cuando constituyen el mensaje completo o preceden a un código `RES-AAAA-NNNNNN`.
3. La solicitud se identifica por el mensaje citado (`replyToExternalMessageId` = `context.id`) o
   por el código, y debe haberse enviado a este propietario en esta conversación. Varias decisiones
   o códigos producen `AMBIGUOUS`.
4. La decisión reutiliza `approveIn` o `rejectIn` con actor `OWNER` (el `approvalResponsibleId`). La
   propuesta de cambio deja la solicitud en `MODIFICATION_REQUESTED`; el mensaje siguiente del
   propietario se añade como nota `CRM:` (`DETAILS_ADDED`), sin modificar fecha, personas ni
   servicio.
5. El resultado se guarda en `messages.ownerReplyOutcome`, se responde al propietario con un texto
   fijo (`ownerTexts`) y se registra `OWNER_REPLY` sin el contenido del mensaje.

![Figura 4. Interpretación de la respuesta del propietario](img/codigo/respuesta-propietario.png)

*Figura 4. Interpretación de la respuesta del propietario — fuente: [src/owner-approval/owner-replies.service.ts](../../src/owner-approval/owner-replies.service.ts) (líneas 77–93)*

### 3.3 Aviso al cliente (M9.3)

[CustomerNoticeService.decided](../../src/owner-approval/customer-notice.service.ts) se ejecuta en
la misma transacción que la decisión; el aviso de aceptación solo puede salir después del commit
que crea la reserva. Clave: `decision-<requestId>-<decisión>`.

*Tabla 2. Reglas del aviso al cliente.*

| Situación | Resultado |
|---|---|
| El cliente es el propio propietario | `OWNER_NUMBER`, sin aviso |
| La conversación la atiende una persona (pausa `MANUAL` o pausa de menos de 24 h) | `PERSON_ATTENDING`, sin aviso |
| Ventana de 24 h abierta | Texto libre en la conversación de origen (español o inglés según la propuesta) |
| Ventana cerrada en Messenger o Instagram | `WINDOW_CLOSED` |
| Ventana cerrada en WhatsApp | Plantilla `reserva_aprobada`, `reserva_no_aprobada` o `reserva_cambio_propuesto`, solo si el cliente escribió por WhatsApp o facilitó su número en el formulario web (`NO_CONSENT`) y `CUSTOMER_DECISION_TEMPLATES_ENABLED=true` (`TEMPLATES_OFF`) |
| Decisión `MODIFICATION_REQUESTED` | Además, traspaso de la conversación a una persona (con `handOff` directo: sin aviso al propietario, que fue quien decidió) |

El identificador del aviso se guarda en `customerNoticeMessageId`; si no fue posible, el motivo se
guarda en `customerNoticeError` y en una nota `CRM:` de la solicitud. El propietario recibe en su
respuesta si el cliente fue avisado. Las decisiones tomadas desde el CRM (`/approve`, `/reject`) no
generan aviso.

## 4. Solicitud de reserva desde la web (IMAP)

1. **Lectura** ([EmailImportService.runOnce](../../src/email/email-import.service.ts)): abre el buzón
   en modo de solo lectura y obtiene los mensajes posteriores al cursor (o de los últimos
   `EMAIL_IMPORT_SINCE_DAYS` días en la primera lectura), en lotes de 100. Solo descarga los correos
   con asunto `Nueva reserva SM-…`, remitente incluido en `WEB_RESERVATION_SENDERS` y tamaño de
   hasta 256 KB.
2. **Análisis**: `mailparser` y `parseWebReservation`
   ([web-reservation.parser.ts](../../src/email/web-reservation.parser.ts)) extraen código `SM-…`,
   nombre, contacto, fecha, hora, personas, preferencia y mensaje. Con
   `WEB_RESERVATION_HOSTING_ACCOUNT`, `submittedByAccount` exige que la primera línea `Received`
   corresponda al envío local de esa cuenta del hosting.
3. **Importación** ([WebReservationService.import](../../src/email/web-reservation.service.ts)), en la
   misma transacción que el avance del cursor:
   - `SKIPPED` por remitente no permitido o no verificado, código duplicado
     (`DUPLICATE_REFERENCE`) o fecha pasada (`PAST_DATE`).
   - Sin `RestaurantConfig`, lanza `ImportDeferredError`: el correo se reintenta en cada pasada
     (`EMAIL_IMPORT_DEFERRED`).
   - Identifica o crea el cliente (por el WhatsApp del formulario o, en su defecto, por el correo)
     sin añadir datos a un cliente existente; lo no utilizable queda en notas `CRM:`.
   - Crea la solicitud de reserva con `sourceChannel = WEBSITE` y `externalReference` = código web.
4. **Contacto por WhatsApp** (`contact`, solo con `WEB_RESERVATION_WHATSAPP=true` y aviso de menos
   de `WEB_RESERVATION_CONTACT_MAX_HOURS`): texto libre si la ventana está abierta y el cliente no
   espera respuesta; en caso contrario, plantilla `solicitud_reserva_web` (5 parámetros), como máximo
   una por cliente cada 24 h y hasta `WEB_RESERVATION_DAILY_LIMIT` por día UTC. Clave
   `webres-<inboundEmailId>`. El motivo de no contactar se guarda en `inbound_emails.contactError`.
5. El registro `inbound_emails` (`IMPORTED`, `SKIPPED` o `FAILED`) y el log `EMAIL_WEB_RESERVATION`
   documentan cada correo. La solicitud de reserva, si es `READY_TO_SEND`, entra en el flujo M9.1
   (sección 3.1).

El límite diario cuenta **todos** los mensajes con plantilla creados ese día (`templateName` no
nulo), incluidos los dirigidos al propietario (también los avisos de traspaso, sección 2.3) y los
avisos al cliente.

## 5. Envío saliente y estados de entrega

### 5.1 Encolado

[OutboundMessagesService.queueOutboundMessage](../../src/messaging/outbound-messages.service.ts):

1. Valida la clave de idempotencia (16 a 80 caracteres `[A-Za-z0-9_-]`). Si ya existe con los mismos
   datos, devuelve el mensaje existente; con datos distintos, 409.
2. `replyTarget`: conversación existente, transporte habilitado (503 si no), longitud permitida,
   destinatario disponible y ventana de 24 h abierta para alguno de los candidatos (primero el
   teléfono, después el identificador del proveedor). Con la ventana cerrada, 409 con
   `windowClosedMessage`.
3. Si escribe un operador con el modo automático activo, pausa a Samanta (`OPERATOR_REPLIED`).
4. Incrementa `lastSequence` y crea el `Message` `QUEUED` con su fila de outbox.

`queueTemplateMessage` sigue el mismo esquema sin comprobar la ventana y guarda `templateName`,
`templateLanguage` y `templateParameters`. Si la plantilla lleva un botón URL dinámico
(`urlButtonParameter`), su valor se guarda al final de `templateParameters` con el prefijo
`\u001Furl-button:` (`storedTemplateParameters`), y `process` lo separa de nuevo
(`templateFromStored`) para `sendTemplate`. La clave de idempotencia compara también ese valor.

`queueImageMessage` (fotos del catálogo) sigue el esquema de `queueOutboundMessage`: misma clave de
idempotencia (con la URL y el pie de foto como datos comparados), `replyTarget` con la ventana de
24 h y el transporte debe implementar `sendImage`. Crea un `Message` `IMAGE` con el pie de foto en
`content` (máx. 1024 o `null`) y un `MessageAttachment` `IMAGE` con la URL y el `mimeType`. Admite
`delayMs`: la fila del outbox nace con `availableAt` en el futuro, para que la foto salga después
del texto encolado antes (sin garantía de orden).

### 5.2 Envío

El dispatcher publica `outbound-<messageId>` y el worker ejecuta `process`:

1. Transacción de reserva: comprueba dirección, estado, transporte, límites (en un `IMAGE`: adjunto
   con URL http(s), `sendImage` disponible y pie de foto de 1024 caracteres como máximo), plantilla
   caducada (`TEMPLATE_TTL_MS`) y ventana. Un mensaje `SENDING` con lease vencido pasa a `UNKNOWN`. Si todo
   es correcto, lo marca `SENDING` con token y lease.
2. Envío fuera de la transacción: `sendImage` (mensajes `IMAGE`), `sendTemplate` o `sendMessage` del
   transporte (figura 5). La clasificación del resultado es la misma para los tres.
3. Transacción de resultado: identificador de Meta → `SENT`; `retry` (429) → `QUEUED` y outbox
   `PENDING` con espera; `failed` → `FAILED` (`<CANAL>_SEND_REJECTED`); `unknown` → `UNKNOWN`
   (`<CANAL>_SEND_UNKNOWN`). Los errores HTTP se registran como `<CANAL>_SEND_HTTP_ERROR` con
   códigos de Meta, sin texto del proveedor.

![Figura 5. Envío al proveedor y clasificación del error](img/codigo/envio-saliente.png)

*Figura 5. Envío al proveedor y clasificación del error — fuente: [src/messaging/outbound-messages.service.ts](../../src/messaging/outbound-messages.service.ts) (líneas 438–470)*

### 5.3 Estados de entrega

Los webhooks guardan los recibos en `message_status_events`. En cada pasada del dispatcher,
`MessageStatusService.reconcileOnce` aplica hasta 50 recibos a sus mensajes con
`nextDeliveryStatus` y actualiza `sentAt`, `deliveredAt`, `providerReadAt` o `failedAt` con la fecha
más temprana. Los recibos que llegan antes que el `SENT` se aplazan 60 s.

## 6. Consulta de la carta por Samanta

Con `SAMANTA_MENU_TOOLS=true` (valor por defecto), el contexto enviado a OpenAI incluye solo los
nombres de las categorías y un índice breve de la carta (máximo 300 elementos y 12 000 bytes). El
resto se obtiene mediante herramientas de solo lectura. La guía funcional está en
[samanta-carta.md](../samanta-carta.md).

*Tabla 3. Herramientas de consulta de la carta.*

| Herramienta | Función |
|---|---|
| `get_menu_categories` | Categorías con elementos visibles |
| `get_restaurant_menu` | Carta completa o de una categoría, paginada |
| `search_menu_items` | Búsqueda por palabras en nombre, descripción o categoría |
| `get_menu_item_details` | Detalle de un elemento (por identificador o nombre exacto) |
| `get_active_promotions` | Promociones vigentes y si aplican hoy según su horario |

Todas las consultas aplican `visibleItemWhere` (figura 6): elementos activos, aprobados, de una
categoría activa, sin promoción vencida ni evento pasado. El mismo filtro valida el servicio de una
solicitud de reserva.

![Figura 6. Filtro del catálogo visible](img/codigo/catalogo-visible.png)

*Figura 6. Filtro del catálogo visible — fuente: [src/samanta/samanta-catalog.ts](../../src/samanta/samanta-catalog.ts) (líneas 11–43)*

El ciclo de [SamantaProvider.generate](../../src/samanta/samanta.provider.ts) (figura 7) envía una
petición por ronda. Si la respuesta contiene llamadas a herramientas, el backend ejecuta hasta 4 por
ronda (`MAX_CALLS_PER_ROUND`) con `SamantaCatalogService.execute`, limita cada resultado a 8000
bytes (`TOOL_OUTPUT_LIMIT`) y devuelve los resultados junto con el razonamiento cifrado
(`store: false`). La última ronda (`SAMANTA_MAX_TOOL_ROUNDS`) se envía con `tool_choice: 'none'`
para obligar a responder. `SAMANTA_TIMEOUT_MS` limita la respuesta completa. Los tokens de todas
las rondas se suman al borrador.

![Figura 7. Ciclo de rondas con herramientas](img/codigo/samanta-herramientas.png)

*Figura 7. Ciclo de rondas con herramientas — fuente: [src/samanta/samanta.provider.ts](../../src/samanta/samanta.provider.ts) (líneas 296–344)*

`execute` nunca lanza excepciones: un argumento inválido o un error de base de datos se devuelve al
modelo como `INVALID_ARGUMENTS`, `UNKNOWN_TOOL` o `CATALOG_UNAVAILABLE` (este último registra
`SAMANTA_TOOL_FAILED`). Los logs `SAMANTA_MENU_TOOLS` y `SAMANTA_PROVIDER_TIMING` informan rondas,
herramientas usadas y tiempo transcurrido.

## 7. Fotos de perfil

[ContactPhotosService.runOnce](../../src/contact-photos/contact-photos.service.ts), cada 5 s:

1. `expire`: las fotos `AVAILABLE` con URL caducada pasan a `EXPIRED` y se borra la URL.
2. `discover`: registra (`PENDING`) las identidades de Instagram o Messenger de la cuenta
   configurada cuyo cliente escribió en los últimos `CONTACT_PHOTOS_ACTIVE_DAYS` días.
3. Selecciona las filas vencidas (`nextSyncAt`) de clientes activos, sin lease vigente, hasta el
   presupuesto de la pasada (`CONTACT_PHOTOS_PER_MINUTE` × 5 s / 60 s, mínimo 1).
4. `sync`: toma un lease de 60 s, consulta `GET /<id>?fields=profile_pic`
   ([meta-profile.client.ts](../../src/contact-photos/meta-profile.client.ts)) y aplica el resultado
   solo si el cliente conserva la identidad consultada.

*Tabla 4. Resultados de la consulta de foto.*

| Resultado | Efecto |
|---|---|
| Foto disponible | `AVAILABLE`; se renueva 12 h antes de la caducidad indicada por Meta (`oe`) |
| Sin foto o sin permiso | `NO_PHOTO` o `UNAVAILABLE` (p. ej. `META_100_33`); nueva consulta a los 7 días |
| Límite de Meta (429) | El canal se pausa durante el tiempo indicado por Meta |
| Error temporal | Reintento a 1, 4, 16 y 64 min (máximo 6 h); tras 5 intentos, `FAILED` durante un día |

El log `CONTACT_PHOTOS_SYNC` contiene solo recuentos; `CONTACT_PHOTO_LOOKUP_FAILED`, el canal y el
código de error.

## 8. Fotos del catálogo: subida y envío por Samanta

### 8.1 Subida

[CommercialItemImagesService.upload](../../src/commercial/commercial-item-images.service.ts)
(`POST /commercial-items/:id/images`, ADMIN):

1. `CatalogPhotoUploadInterceptor` lee con multer, en memoria, un único archivo `file` de hasta
   5 MB; cualquier error de multer (archivo mayor, otro campo, dos archivos) se devuelve como 400 en
   español.
2. `validateCatalogPhoto`: el formato se decide por los bytes mágicos (JPEG `FF D8 FF`; PNG con firma
   e `IHDR`), no por el nombre ni el `Content-Type`.
3. Sin escribir nada, comprueba que el elemento existe (404) y que tiene menos de 5 fotos (409).
4. `MediaStorageService.saveCatalogImage` escribe `MEDIA_DIR/catalog/<uuid>.<ext>` de forma atómica
   (archivo temporal y `rename`).
5. Transacción `Serializable`: bloquea la fila del elemento, vuelve a contar (409), decide la principal
   (la primera foto, o `isPrimary: "true"`, que desmarca la anterior) y crea la fila con la URL
   `<MEDIA_PUBLIC_BASE_URL>/catalog/<archivo>`. Si la transacción falla, borra el archivo.
6. Responde el elemento completo (`CommercialItemsService.findOne`).

El borrado (`DELETE …/images/:imageId`) elimina la fila, pasa la principal a la siguiente y, después
del commit, borra el archivo si es local y ninguna otra fila usa su URL. `GET /media/catalog/:file`
sirve los archivos sin autenticación ([02-modulos.md](02-modulos.md), sección 9.4).

### 8.2 Fotos en las respuestas de Samanta

1. Las herramientas de la carta devuelven `hasImage` en cada resumen (fotos con URL http(s)), nunca
   la URL.
2. La salida estructurada (`samanta-v6`) incluye `images`: ids de elementos, solo cuando el cliente
   pide ver fotos, la carta o un plato concreto. `parseDraftResponse` acepta su ausencia (lista
   vacía), descarta lo que no es un UUID y se queda con los 3 primeros sin repetir.
3. Al registrar la respuesta, `catalogImages` conserva los ids de elementos visibles
   (`visibleItemWhere`) con foto: la principal o, si no, la primera por orden con URL http(s). Los
   ids válidos se guardan en `SamantaDraft.imageItemIds`.
4. **Modo automático con envío:** en la misma transacción que encola el texto
   (`samanta-auto-<draftId>`), `queueReplyImages` encola un `IMAGE` por foto con las claves
   `samanta-auto-<draftId>-img1…3`, el nombre del elemento como pie de foto y
   `delayMs = IMAGE_SEND_DELAY_MS (2 s) + 0,5 s × índice`. Si la respuesta tuvo una acción de reserva
   (texto fijo del backend), no se envían fotos.
5. **Modo sombra o borrador manual:** el borrador `READY` guarda los ids; al aprobarlo, después del
   texto (`samanta-<draftId>`), se vuelven a resolver las fotos y se encolan con
   `samanta-<draftId>-img1…3`. Repetir la aprobación no encola nada más.
6. Una foto que el canal rechaza al encolar (p. ej. ventana cerrada o canal sin `sendImage`) se omite
   y se registra `SAMANTA_IMAGE_NOT_QUEUED`; como todas las comprobaciones ocurren antes de escribir,
   la transacción del texto sigue siendo válida.
7. Las respuestas de la API de borradores añaden `images` (`withImages`): `{ itemId, name, url }`
   resueltos en el momento de la consulta.

En el envío, el worker usa `sendImage` ([sección 5.2](#52-envío)): WhatsApp manda
`{ type: "image", image: { link, caption } }`; Messenger e Instagram, un adjunto
`{ type: "image", payload: { url, is_reusable: true } }` sin pie de foto. Meta descarga la imagen
desde `MEDIA_PUBLIC_BASE_URL`, que por eso debe ser pública.
