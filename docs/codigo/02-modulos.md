# Módulos del código fuente

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 02 — Módulos del código fuente |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Convenciones y dependencias](#1-convenciones-y-dependencias)
2. [Acceso: auth, users, roles, strategies](#2-acceso-auth-users-roles-strategies)
3. [Negocio: restaurant-config, commercial, customers](#3-negocio-restaurant-config-commercial-customers)
4. [Mensajería: messaging, whatsapp, messenger, instagram](#4-mensajería-messaging-whatsapp-messenger-instagram)
5. [Reservas de la web: email](#5-reservas-de-la-web-email)
6. [Asistente: samanta](#6-asistente-samanta)
7. [Reservas: reservation-requests, reservations](#7-reservas-reservation-requests-reservations)
8. [Aprobación del propietario: owner-approval](#8-aprobación-del-propietario-owner-approval)
9. [Complementos: contact-photos, statistics, health, media](#9-complementos-contact-photos-statistics-health-media)
10. [Infraestructura: common, config, database, dto](#10-infraestructura-common-config-database-dto)

## 1. Convenciones y dependencias

### 1.1 Convenciones

Cada apartado describe la responsabilidad del módulo, sus archivos principales, sus dependencias,
las rutas que expone, las variables de entorno que lee y los puntos de atención conocidos. Los
contratos HTTP completos (cuerpos, errores y ejemplos) están en
[docs/frontend-api](../frontend-api/README.md); las variables, en
[05-configuracion.md](05-configuracion.md).

En las tablas de rutas, **A** = ADMIN, **O** = OWNER y **Op** = OPERATOR. El rol SUPPORT no tiene
acceso a ninguna ruta de negocio. Las rutas protegidas usan `AccessTokenGuard`, `RolesGuard` y el
decorador `@Roles(...)`.

### 1.2 Dependencias entre módulos

```mermaid
flowchart TD
  App[AppModule] --> Auth & Users & Customers & Messaging & Samanta & OwnerApproval & Email
  Auth[auth] --> Users[users]
  Messaging[messaging] --> Customers[customers]
  Messaging --> WAT[whatsapp-transport] & MET[messenger-transport] & IGT[instagram-transport]
  WA[whatsapp] --> Messaging & WAT & Customers
  MS[messenger] --> Messaging & MET & Customers
  IG[instagram] --> Messaging & IGT & Customers
  Samanta[samanta] --> Messaging & RS[reservation-support] & OwnerApproval
  Email[email] --> Messaging & RS
  RR[reservation-requests] --> RS
  RV[reservations] --> RS
  OwnerApproval[owner-approval] --> Messaging & RR
  Photos[contact-photos] --> IGT & MET
  Commercial[commercial] --> Media[media]
```

*Figura 1. Dependencias principales entre módulos (importaciones de NestJS).*

`DatabaseModule` es global (`@Global`) y provee `PrismaService` a todos los módulos; el
`ConfigModule` de `@nestjs/config` también es global. Mensajería invoca a Samanta y al manejador
del propietario mediante los puentes descritos en [01-arquitectura.md](01-arquitectura.md),
sección 6.6.

## 2. Acceso: auth, users, roles, strategies

### 2.1 auth

Inicio de sesión, tokens, sesiones y recuperación de contraseña.

- **Archivos:** [auth.service.ts](../../src/auth/auth.service.ts) (inicio de sesión, renovación con
  rotación, cierre de sesión), [sessions.service.ts](../../src/auth/sessions.service.ts),
  [password-reset.service.ts](../../src/auth/password-reset.service.ts),
  [throttle-tracker.ts](../../src/auth/throttle-tracker.ts), [guards/](../../src/auth/guards/),
  [decorators/](../../src/auth/decorators/),
  [mail/resend-mail.service.ts](../../src/auth/mail/resend-mail.service.ts).
- **Dependencias:** `users`, `strategies`, `@nestjs/jwt`, `@nestjs/throttler`, Resend.
- **Exporta:** `JwtModule`, `PassportModule`, `RolesGuard`.
- **Variables:** `JWT_SECRET`, `JWT_EXPIRES_IN`, `JWT_REFRESH_SECRET`, `JWT_REFRESH_EXPIRES_IN`,
  `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `PASSWORD_RESET_TOKEN_TTL_MINUTES`,
  `FRONTEND_RESET_PASSWORD_URL` y, en `main.ts`, `TRUST_PROXY`.

*Tabla 1. Rutas del módulo auth.*

| Ruta | Acceso | Observación |
|---|---|---|
| `POST /auth/login` | Pública | 5 intentos por minuto por IP y correo |
| `POST /auth/refresh` | Pública | Rota el token de renovación (un solo uso) |
| `POST /auth/logout` | Token | Revoca la sesión |
| `GET /auth/me` | Token | Usuario de la sesión |
| `GET /auth/test-admin` | A | Ruta de prueba |
| `POST /auth/forgot-password` | Pública | 3 por minuto; respuesta siempre idéntica |
| `POST /auth/reset-password` | Pública | 5 por minuto; revoca todas las sesiones del usuario |

Contrato: [01-auth-usuarios.md](../frontend-api/01-auth-usuarios.md).

**Puntos de atención**
- El token de renovación se guarda como SHA-256 en `sessions.refreshTokenHash`. La sesión caduca a
  los 7 días fijos (`expiresAt.setDate(+7)` en `login`), con independencia de
  `JWT_REFRESH_EXPIRES_IN`.
- El constructor de `ResendMailService` lanza una excepción si falta `RESEND_API_KEY`: sin esa
  variable la aplicación no arranca, tampoco en desarrollo.
- El limitador de intentos usa almacenamiento en memoria del proceso y solo se aplica a las rutas
  con `@UseGuards(ThrottlerGuard)`. La clave combina IP y correo (o token) porque el BFF hace que
  todas las peticiones lleguen desde la misma IP; detrás de Traefik se requiere `TRUST_PROXY`.
- `AccessTokenStrategy` consulta el usuario y la sesión en cada petición: la revocación de una
  sesión o la desactivación de un usuario tienen efecto inmediato.
- [enums/role.enum.ts](../../src/auth/enums/role.enum.ts) no se utiliza; los roles son el enum
  `RoleCode` generado por Prisma.

### 2.2 users

Administración de usuarios ([users.service.ts](../../src/users/users.service.ts)). Solo rol A.

*Tabla 2. Rutas del módulo users.*

| Ruta | Observación |
|---|---|
| `POST /users`, `GET /users`, `GET /users/:id`, `PATCH /users/:id` | Correo único; `passwordHash` nunca se devuelve |
| `PATCH /users/:id/status` | La desactivación revoca las sesiones del usuario |
| `PATCH /users/:id/roles` | Reemplaza los roles |

**Puntos de atención:** no es posible desactivar ni retirar el rol ADMIN al último administrador
activo (transacción `Serializable`). El usuario de sistema de Samanta (`SAMANTA_USER_ID`) no figura
en el listado y las rutas por identificador responden 404 para él.

### 2.3 roles

[roles.module.ts](../../src/roles/roles.module.ts) es un módulo vacío. Los roles son filas de la
tabla `roles`, creadas por el seed, y el enum `RoleCode` (ADMIN, OWNER, OPERATOR, SUPPORT).

### 2.4 strategies

[access-token.strategy.ts](../../src/strategies/access-token.strategy.ts) implementa la estrategia
`jwt` de Passport: lee el token Bearer, exige `sub` y `sessionId`, verifica que el usuario y la
sesión estén activos y devuelve el `AuthenticatedUser` que inyecta `@CurrentUser()`. Lee
`JWT_SECRET`.

## 3. Negocio: restaurant-config, commercial, customers

### 3.1 restaurant-config

Configuración única del restaurante (`scope = GLOBAL`):
[restaurant-config.service.ts](../../src/restaurant-config/restaurant-config.service.ts).

*Tabla 3. Rutas del módulo restaurant-config.*

| Ruta | Acceso |
|---|---|
| `GET /restaurant-config` | A, O, Op (404 si aún no existe) |
| `PUT /restaurant-config` | A (crea o reemplaza en una transacción `Serializable`) |

Contrato: [02-configuracion-catalogo.md](../frontend-api/02-configuracion-catalogo.md).

**Puntos de atención**
- Numerosas funciones dependen de esta configuración: los códigos de solicitudes de reserva y de
  reservas (`timeZone`), el contexto de Samanta, la importación de correo (sin configuración queda
  en `EMAIL_IMPORT_DEFERRED`) y el flujo del propietario (`ownerWhatsappNumber` y
  `approvalResponsibleId`).
- Si `ownerWhatsappNumber` se omite en el `PUT`, se conserva el valor guardado; `null` lo elimina.
  No puede coincidir con `whatsappNumber`. `approvalResponsibleId` debe corresponder a un usuario
  activo con rol OWNER.

### 3.2 commercial

Catálogo comercial: categorías y elementos (platos, bebidas, servicios, promociones y eventos) con
variantes, imágenes, preguntas frecuentes y horarios.
[commercial-items.service.ts](../../src/commercial/commercial-items.service.ts),
[commercial-item-images.service.ts](../../src/commercial/commercial-item-images.service.ts) (fotos
subidas), [catalog-photo-upload.interceptor.ts](../../src/commercial/catalog-photo-upload.interceptor.ts)
(multer en memoria, un archivo de hasta 5 MB),
[commercial-categories.service.ts](../../src/commercial/commercial-categories.service.ts),
[commercial.utils.ts](../../src/commercial/commercial.utils.ts).

*Tabla 4. Rutas del módulo commercial.*

| Ruta | Acceso |
|---|---|
| `GET /commercial-categories`, `GET /commercial-categories/:id` | A, O, Op |
| `POST /commercial-categories`, `PATCH /commercial-categories/:id`, `PATCH …/:id/status` | A |
| `GET /commercial-items`, `GET /commercial-items/:id` | A, O, Op |
| `POST /commercial-items`, `PATCH /commercial-items/:id`, `PATCH …/:id/status`, `PATCH …/:id/approval` | A |
| `POST /commercial-items/:id/images` (`multipart/form-data`), `DELETE …/:id/images/:imageId`, `PATCH …/:id/images/:imageId/primary` | A (responden 200 con el elemento completo) |

**Puntos de atención:** Samanta y la validación de reservas solo consideran elementos activos,
aprobados (`APPROVED`), de una categoría activa, sin promoción vencida ni evento pasado
(`visibleItemWhere`, [04-flujos.md](04-flujos.md), sección 6). Un cambio en el catálogo modifica el
hash de conocimiento y deja en `STALE` los borradores `READY`. Los nombres se normalizan sin tildes
y en minúsculas para las restricciones de unicidad.

**Fotos del catálogo:** la subida valida el formato por bytes mágicos (solo JPEG o PNG; el
`Content-Type` del cliente no cuenta), el tamaño (5 MB, el límite de WhatsApp) y el máximo de 5 fotos
por elemento (409). Comprueba el elemento y el límite antes de escribir, guarda el archivo con
`MediaStorageService` y crea la fila en una transacción `Serializable` que bloquea la fila del
elemento (`SELECT … FOR UPDATE`); si la transacción falla, borra el archivo. La primera foto (o la
primera sin principal) queda principal; al borrar la principal pasa la siguiente por
`displayOrder`. El archivo de una foto borrada se elimina después del commit, solo si ninguna otra
fila usa la misma URL; `PATCH /commercial-items/:id` con `images` hace lo mismo con las fotos
subidas que quita. Los cambios de fotos no devuelven el elemento a `DRAFT`.

### 3.3 customers

Clientes, estado comercial e intereses ([customers.service.ts](../../src/customers/customers.service.ts)).
El módulo también resuelve la identidad de quien escribe por un canal.

*Tabla 5. Rutas del módulo customers.*

| Ruta | Acceso |
|---|---|
| `GET /customers`, `GET /customers/:id` | A, O, Op |
| `POST /customers`, `PATCH /customers/:id`, `PATCH /customers/:id/status` | A, Op |
| `POST /customers/:id/interests` (200), `DELETE /customers/:id/interests/:commercialItemId` (204) | A, Op |

Contrato: [03-clientes-reservas.md](../frontend-api/03-clientes-reservas.md).

Métodos que usa la mensajería, siempre dentro de la transacción del llamador:
`findOrCreateByContact` (teléfono o correo), `findOrCreateByProviderIdentity` (PSID o IGSID dentro
de su cuenta), `findOrCreateByWhatsApp` (BSUID primero, después teléfono), `replaceWhatsAppUserId`
y `setNameIfMissing`.

**Puntos de atención:** los clientes nunca se fusionan automáticamente. Un teléfono que pertenece a
otro cliente no se traslada (código `WHATSAPP_PHONE_IN_OTHER_CUSTOMER`). El nombre que informa el
proveedor solo se asigna a un cliente sin nombre. La normalización de teléfonos usa libphonenumber
([contact-normalization.ts](../../src/common/contact-normalization.ts)); un número nacional exige
`phoneCountry`.

## 4. Mensajería: messaging, whatsapp, messenger, instagram

### 4.1 messaging

Núcleo común a todos los canales: conversaciones, mensajes, outbox transaccional, colas BullMQ y
estados de entrega.

- **Archivos:** [messages.service.ts](../../src/messaging/messages.service.ts) (ingestión),
  [inbound-message.command.ts](../../src/messaging/inbound-message.command.ts) (validación del
  comando interno), [outbound-messages.service.ts](../../src/messaging/outbound-messages.service.ts)
  (encolado, ventana de 24 h y envío),
  [message-processor.service.ts](../../src/messaging/message-processor.service.ts) (worker de
  entrada), [messaging-outbox.service.ts](../../src/messaging/messaging-outbox.service.ts)
  (dispatcher), [messaging-queue.service.ts](../../src/messaging/messaging-queue.service.ts)
  (BullMQ), [message-status.service.ts](../../src/messaging/message-status.service.ts) (recibos),
  [messaging-transaction.service.ts](../../src/messaging/messaging-transaction.service.ts),
  [channel-transport.ts](../../src/messaging/channel-transport.ts) y
  [channel-adapter.ts](../../src/messaging/channel-adapter.ts) (contratos de canal),
  [meta-webhook.ts](../../src/messaging/meta-webhook.ts) (verificación y firma),
  [contact-names.ts](../../src/messaging/contact-names.ts),
  [send-diagnostic.ts](../../src/messaging/send-diagnostic.ts),
  [conversations.service.ts](../../src/messaging/conversations.service.ts).
- **Dependencias:** `customers` y los tres módulos `*-transport`. La lista de canales se declara en
  un único punto: el proveedor `CHANNEL_TRANSPORTS` de
  [messaging.module.ts](../../src/messaging/messaging.module.ts).
- **Exporta:** `MessagesService`, `MessageStatusService`, `MessagingTransactionService`,
  `OutboundMessagesService`, `AssistantBridge`, `OwnerReplyBridge`.
- **Variables:** `MESSAGING_ENABLED`, `REDIS_URL`, `MESSAGING_QUEUE_PREFIX`.

*Tabla 6. Rutas del módulo messaging.*

| Ruta | Acceso | Observación |
|---|---|---|
| `GET /conversations`, `GET /conversations/:id`, `GET /conversations/:id/messages` | A, O, Op | Bandeja e historial |
| `POST /conversations/:id/messages` | A, Op | 202. Cabecera `Idempotency-Key` obligatoria. Pausa a Samanta automática (`OPERATOR_REPLIED`) |
| `PATCH /conversations/:id/read` | A, Op | Marca como leídos los mensajes hasta `throughMessageId` |
| `PATCH /conversations/:id/assistant` | A, Op | Pausa o reanuda a Samanta; al reanudar, Samanta responde el último mensaje pendiente |
| `PATCH /conversations/:id/assignee` | A, Op | OPERATOR solo toma conversaciones libres o se desasigna de las propias |

Contrato: [04-bandeja-samanta.md](../frontend-api/04-bandeja-samanta.md).

**Puntos de atención**
- `MESSAGING_ENABLED` solo admite `true` o `false`; un valor vacío provoca un error en el arranque.
- Un mensaje `SENDING` con el lease vencido pasa a `UNKNOWN` y no se reenvía. Este comportamiento
  es deliberado: un reintento podría duplicar un envío real.
- `OutboundMessageDto` solo admite `type: 'TEXT'` (máximo 4096 caracteres). Cada transporte aplica
  además su propio límite: WhatsApp 4096 caracteres, Messenger 2000, Instagram 1000 bytes UTF-8.
- Las imágenes salientes no tienen ruta HTTP: solo las encola el backend con
  `OutboundMessagesService.queueImageMessage` (fotos del catálogo de Samanta). Son mensajes `IMAGE`
  con el pie de foto en `content` (máx. 1024) y un adjunto `IMAGE` con la URL; usan la misma clave
  de idempotencia, ventana de 24 h y outbox que el texto, y el worker llama a
  `ChannelTransport.sendImage` (opcional en el contrato; los tres canales lo implementan). WhatsApp
  envía `{ type: "image", image: { link, caption } }`; Messenger e Instagram, un adjunto `image`
  con `is_reusable: true` y sin pie de foto.
- El código contiene marcas `TODO` de auditoría (`MESSAGE_PROCESSED`, `ASSISTANT_PAUSED`, etc.)
  pendientes de implementar.

### 4.2 whatsapp

Integración con WhatsApp Cloud API. [whatsapp.adapter.ts](../../src/whatsapp/whatsapp.adapter.ts)
actúa como adaptador de entrada (`parse`) y como transporte de salida (`sendMessage`,
`sendTemplate`). [whatsapp.service.ts](../../src/whatsapp/whatsapp.service.ts) orquesta el webhook.
[approved-templates.ts](../../src/whatsapp/approved-templates.ts) contiene el texto exacto de cada
plantilla aprobada en Meta (figura 2). `WhatsAppTransportModule` exporta `WhatsAppConfig` y el
adaptador para la mensajería.

*Tabla 7. Rutas del módulo whatsapp.*

| Ruta | Observación |
|---|---|
| `GET /webhooks/whatsapp` | Verificación `hub.challenge` con `WHATSAPP_VERIFY_TOKEN` |
| `POST /webhooks/whatsapp` | Firma `X-Hub-Signature-256` con `META_APP_SECRET` sobre el cuerpo sin procesar |

**Variables:** `WHATSAPP_ENABLED`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`,
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_API_VERSION`,
`META_APP_SECRET`.

![Figura 2. Validación y renderizado de plantillas aprobadas](img/codigo/plantillas-aprobadas.png)

*Figura 2. Validación y renderizado de plantillas aprobadas — fuente: [src/whatsapp/approved-templates.ts](../../src/whatsapp/approved-templates.ts) (líneas 22–48)*

`renderApprovedTemplate` exige que el número de parámetros coincida con los marcadores `{{n}}` del
texto aprobado; en caso contrario lanza una excepción antes de encolar el envío.

**Puntos de atención**
- Solo se aceptan eventos de `WHATSAPP_BUSINESS_ACCOUNT_ID` y `WHATSAPP_PHONE_NUMBER_ID`; el resto
  se descarta sin error.
- Meta puede omitir el teléfono (`from`) y enviar solo el BSUID (`from_user_id`). El cliente se
  identifica primero por BSUID. Los cambios de BSUID (`user_changed_user_id`) se aplican antes de la
  ingestión.
- Los botones (de plantilla o interactivos) se registran como texto con `isButtonReply = true` y
  `replyToExternalMessageId` igual a `context.id`. Las imágenes y documentos se guardan como
  adjunto con su `externalMediaId`, sin descargarlos. El resto de tipos se registra como `OTHER`.
- Toda modificación de una plantilla en Meta debe reflejarse en `approved-templates.ts`; las pruebas
  verifican el número de parámetros.
- `sendTemplate` admite un botón URL dinámico (`OutboundTemplate.urlButtonParameter`): lo envía como
  componente `{ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text }] }`.
  Sin migración: el parámetro se guarda en `messages.templateParameters` detrás de los del cuerpo,
  con el prefijo `\u001Furl-button:` (`storedTemplateParameters` / `templateFromStored` en
  [channel-transport.ts](../../src/messaging/channel-transport.ts)). Solo lo usa
  `aviso_atencion_personal`.

### 4.3 messenger

Messenger de la página de Facebook (canal `FACEBOOK`, prefijo de errores `MESSENGER`).
[messenger.adapter.ts](../../src/messenger/messenger.adapter.ts),
[messenger.service.ts](../../src/messenger/messenger.service.ts). Rutas `GET` y
`POST /webhooks/messenger`. Guía: [messenger-postman.md](../messenger-postman.md).

**Variables:** `MESSENGER_ENABLED`, `MESSENGER_PAGE_ID`, `MESSENGER_PAGE_ACCESS_TOKEN`,
`MESSENGER_VERIFY_TOKEN`, `MESSENGER_API_VERSION`, `META_APP_SECRET`.

**Puntos de atención:** la entrega también se confirma por *watermark* (`deliveredByWatermark`, con
tolerancia `WATERMARK_TOLERANCE_MS` de 2 s). Los recibos de lectura y los *postbacks* no se
procesan. El nombre del cliente se solicita a Graph (`fetchSenderName`), con un máximo de 3
consultas por webhook.

### 4.4 instagram

Instagram mediante la API con inicio de sesión de Facebook.
[instagram.adapter.ts](../../src/instagram/instagram.adapter.ts),
[instagram.service.ts](../../src/instagram/instagram.service.ts). Rutas `GET` y
`POST /webhooks/instagram`. Configuración en Meta: [instagram-webhook.md](../instagram-webhook.md).

**Variables:** `INSTAGRAM_ENABLED`, `INSTAGRAM_ACCOUNT_ID`, `INSTAGRAM_VERIFY_TOKEN`,
`INSTAGRAM_ACCESS_TOKEN` (opcional), `INSTAGRAM_API_VERSION`, `META_APP_SECRET`.

**Puntos de atención:** sin `INSTAGRAM_ACCESS_TOKEN` el canal recibe mensajes, pero su transporte
figura como desactivado (`enabled` equivale a `canSend`) y no responde. El canal no procesa recibos
de entrega: los mensajes enviados permanecen en `SENT`. Los adjuntos se registran como `OTHER` con
un texto fijo. El límite de 1000 se mide en bytes; Samanta dispone del 80 % (`assertCanReply`).

## 5. Reservas de la web: email

Importación de las reservas del sitio web que llegan por correo.
[email-import.service.ts](../../src/email/email-import.service.ts) (temporizador y cursor),
[mailbox-reader.ts](../../src/email/mailbox-reader.ts) (IMAP con imapflow),
[web-reservation.parser.ts](../../src/email/web-reservation.parser.ts) (asunto
`Nueva reserva SM-…` y cuerpo), [web-reservation.service.ts](../../src/email/web-reservation.service.ts)
(cliente, solicitud de reserva y contacto por WhatsApp). No expone rutas. Depende de `messaging` y
`reservation-support`.

**Variables:** `EMAIL_*` y `WEB_RESERVATION_*` ([05-configuracion.md](05-configuracion.md),
sección 3.9).

**Puntos de atención**
- Sin `WEB_RESERVATION_HOSTING_ACCOUNT`, un remitente falsificado puede crear solicitudes de
  reserva. Si además `WEB_RESERVATION_WHATSAPP=true`, se registra `EMAIL_SENDER_UNVERIFIED` al
  arrancar.
- Una contraseña rechazada pausa la lectura 30 min, 2 h y 6 h, porque cPanel bloquea la IP tras
  varios intentos fallidos. La pausa reside en memoria: un reinicio del backend la anula.
- El cursor (`mailbox_cursors`) avanza en la misma transacción que cada importación. Un correo que
  falla 5 veces consecutivas se registra como `EMAIL_UNSTORABLE`.
- `MailboxReader` es una clase abstracta para permitir su sustitución en las pruebas.

## 6. Asistente: samanta

Asistente de inteligencia artificial con dos modos: **borradores manuales** (un operador los
solicita y los aprueba) y **modo automático** (Samanta responde tras cada mensaje del cliente).

- **Archivos:** [samanta.service.ts](../../src/samanta/samanta.service.ts) (borradores manuales),
  [samanta-auto.service.ts](../../src/samanta/samanta-auto.service.ts) (modo automático),
  [samanta.provider.ts](../../src/samanta/samanta.provider.ts) (OpenAI, instrucciones y
  `PROMPT_VERSION`), [samanta-context.service.ts](../../src/samanta/samanta-context.service.ts)
  (contexto JSON y hash de conocimiento), [samanta-catalog.ts](../../src/samanta/samanta-catalog.ts)
  (herramientas de consulta de la carta),
  [samanta-reservations.ts](../../src/samanta/samanta-reservations.ts) (propuesta y confirmación de
  reservas, textos fijos), [samanta-drafts.ts](../../src/samanta/samanta-drafts.ts) (`handOff`,
  `latestActivity`, `activeGeneration`, `withImages` y `queueReplyImages` para las fotos),
  [handoff-reasons.ts](../../src/samanta/handoff-reasons.ts) (lista cerrada de motivos de traspaso
  y su texto para el propietario).
- **Dependencias:** `messaging`, `reservation-support`, `owner-approval` (`HandoffNoticeService`).

*Tabla 8. Rutas del módulo samanta.*

| Ruta | Acceso |
|---|---|
| `POST /conversations/:id/assistant-drafts` | A, Op (cabecera `Idempotency-Key`) |
| `GET /conversations/:id/assistant-drafts`, `GET …/:draftId` | A, O, Op |
| `PATCH …/:draftId` (edición con `revision`), `POST …/:draftId/approve` (202), `POST …/:draftId/reject` | A, Op |

Guías: [samanta-postman.md](../samanta-postman.md), [samanta-carta.md](../samanta-carta.md).

**Puntos de atención**
- `SAMANTA_AUTO_ENABLED=true` exige `SAMANTA_ENABLED=true` y `MESSAGING_ENABLED=true`; sin la
  segunda condición solo se registra `SAMANTA_AUTO_REQUIRES_MESSAGING` y el temporizador no arranca.
- `SAMANTA_AUTO_SEND=false` activa el modo sombra: las respuestas quedan `READY` y no se registran
  solicitudes de reserva.
- Los borradores manuales nunca registran solicitudes de reserva; solo lo hace el modo automático
  con envío activado.
- Las variables numéricas solo se validan con `SAMANTA_ENABLED=true`; en caso contrario se usan los
  valores por defecto.
- Los límites diario y de concurrencia cuentan los borradores de ambos modos (`generationStartedAt`).
- **Fotos (`samanta-v6`):** la salida estructurada incluye `images` (ids de elementos; `parseImages`
  descarta lo que no es un UUID y se queda con 3). Las herramientas solo dicen `hasImage`; nunca
  envían URLs al modelo. `catalogImages` valida cada id contra `visibleItemWhere` y la foto
  principal (o la primera con URL http(s)); los ids válidos se guardan en
  `SamantaDraft.imageItemIds`. Las respuestas de la API añaden `images` (`{ itemId, name, url }`,
  resueltas en el momento). Las fotos se encolan después del texto: en el modo automático al
  responder (`samanta-auto-<draftId>-imgN`, salvo si hubo acción de reserva), y en el modo sombra o
  manual al aprobar (`samanta-<draftId>-imgN`). Una foto que el canal rechaza al encolar se omite
  (`SAMANTA_IMAGE_NOT_QUEUED`) sin anular el texto.
- **Traspaso a una persona:** el modo automático pausa con `HandoffNoticeService.handOff(tx, id,
  motivo)`, que llama a `handOff` y, solo si esa llamada pausó la conversación, avisa al
  propietario (sección 8). El modo sombra y los borradores manuales no pausan (aunque marquen
  `requiresHuman`) y por eso no avisan.

## 7. Reservas: reservation-requests, reservations

### 7.1 reservation-requests

Solicitudes de reserva (código `RES-AAAA-NNNNNN`):
[reservation-requests.service.ts](../../src/reservation-requests/reservation-requests.service.ts).

*Tabla 9. Rutas del módulo reservation-requests.*

| Ruta | Acceso | Observación |
|---|---|---|
| `GET /reservation-requests`, `GET /reservation-requests/:id` | A, O, Op | |
| `POST /reservation-requests`, `PATCH /reservation-requests/:id` | A, Op | Estado calculado: `INCOMPLETE_DATA` o `READY_TO_SEND` |
| `PATCH /reservation-requests/:id/status` | A, Op | Solo admite `CANCELLED` |
| `POST /reservation-requests/:id/approve` | A, O | Crea la reserva `CONFIRMED`; idempotente |
| `POST /reservation-requests/:id/reject` | A, O | Idempotente |

`approveIn` y `rejectIn` operan dentro de una transacción del llamador; la respuesta del
propietario por WhatsApp los invoca con `actorType = OWNER`.

**Puntos de atención**
- La aprobación o el rechazo desde el CRM no avisan al cliente: el aviso (M9.3) solo se genera a
  partir de la respuesta del propietario por WhatsApp.
- Las solicitudes de reserva creadas manualmente no se envían al propietario (sección 8).
- El número del código procede de una única secuencia (`reservation_request_code_seq`); el año del
  prefijo es el vigente en la zona del restaurante, pero el contador no se reinicia cada año.
- Todo cambio de estado debe invocar `recordRequestStatusChange`
  ([reservation-request-history.ts](../../src/reservations/reservation-request-history.ts)) en la
  misma transacción.

### 7.2 reservations

Reservas del calendario (código `R-AAAA-NNNNNN`):
[reservations.service.ts](../../src/reservations/reservations.service.ts); reglas en
[reservation-rules.ts](../../src/reservations/reservation-rules.ts).
`ReservationSupportModule` ([reservation-support.service.ts](../../src/reservations/reservation-support.service.ts))
se comparte con solicitudes, Samanta y correo: transacción con reintentos, configuración, códigos y
validación de cliente y elemento comercial.

*Tabla 10. Rutas del módulo reservations.*

| Ruta | Acceso |
|---|---|
| `GET /reservations`, `GET /reservations/:id` | A, O, Op |
| `POST /reservations` | A (reserva manual sin solicitud) |
| `PATCH /reservations/:id`, `PATCH …/:id/status`, `PATCH …/:id/assignee`, `POST …/:id/notes`, `PATCH …/:id/reschedule` | A, Op |

Guías: [reservation-calendar-postman.md](../reservation-calendar-postman.md),
[reservations-postman.md](../reservations-postman.md).

**Puntos de atención:** un cambio de `reservationAt` registra historial y deja la reserva en
`RESCHEDULED`. `IN_SERVICE` y `NO_SHOW` exigen que haya llegado la hora de la reserva.

## 8. Aprobación del propietario: owner-approval

Flujo M9: envío de las solicitudes de reserva al WhatsApp del propietario (M9.1), procesamiento de
sus respuestas (M9.2) y aviso al cliente (M9.3). También el aviso al propietario cuando Samanta pasa
una conversación a una persona.

- **Archivos:** [owner-approval.service.ts](../../src/owner-approval/owner-approval.service.ts)
  (M9.1, temporizador), [owner-replies.service.ts](../../src/owner-approval/owner-replies.service.ts)
  (M9.2, dentro del worker), [customer-notice.service.ts](../../src/owner-approval/customer-notice.service.ts)
  (M9.3), [owner-approval.config.ts](../../src/owner-approval/owner-approval.config.ts),
  [owner-conversation.ts](../../src/owner-approval/owner-conversation.ts) (contacto y conversación
  «Propietario», compartidos), [handoff-notice.service.ts](../../src/owner-approval/handoff-notice.service.ts)
  y [handoff-notice.config.ts](../../src/owner-approval/handoff-notice.config.ts) (aviso de traspaso).
- **Dependencias:** `messaging`, `reservation-requests`. No expone rutas. Exporta
  `HandoffNoticeService` para `samanta`.
- **Variables:** `OWNER_APPROVAL_*`, `CUSTOMER_DECISION_*`, `HANDOFF_NOTIFY_*`.

**Puntos de atención**
- Solo se envían solicitudes `READY_TO_SEND`, con fecha futura, creadas hace menos de
  `OWNER_APPROVAL_MAX_AGE_HOURS` y originadas por Samanta (`samantaProposal`) o por la web
  (`inboundEmails`).
- Una solicitud cuyo envío terminó en `FAILED` o `UNKNOWN` vuelve a `READY_TO_SEND` y no se reenvía
  (`ownerMessageId` ya está asignado); la decisión corresponde a una persona desde el CRM.
- El propietario se identifica porque el teléfono del remitente (`messages.recipientPhone` en un
  mensaje entrante) coincide con `ownerWhatsappNumber`. Si Meta oculta el teléfono y solo envía el
  BSUID, la respuesta no se reconoce como del propietario (comportamiento no verificado en
  producción).
- El propietario tiene un registro `Customer` («Propietario») con Samanta en pausa `MANUAL`.
- `OWNER_APPROVAL_TEXT_FALLBACK_ENABLED=true` es una medida temporal: envía texto en lugar de la
  plantilla y solo con la ventana de 24 h del propietario abierta.
- **Aviso de traspaso** (`HANDOFF_NOTIFY_ENABLED`, apagado por defecto): independiente de M9.1 (no
  necesita `OWNER_APPROVAL_ENABLED` ni `approvalResponsibleId`, solo `ownerWhatsappNumber`). Se
  encola en la transacción del traspaso, por el outbox, en la conversación «Propietario»: texto
  libre con la ventana del propietario abierta, plantilla `aviso_atencion_personal` con botón URL
  si está cerrada. Clave `handoff-<conversationId>-<assistantPausedAt en base 36>`. Todo el aviso
  corre dentro de un `SAVEPOINT`: si no se puede encolar (sin número, número inválido, conversación
  del propio dueño, WhatsApp apagado, tope diario, rechazo del outbox o error de base de datos) se
  deshace solo el aviso, se registra `HANDOFF_NOTIFY_SKIPPED` y el traspaso sigue. Un conflicto de
  serialización sí se propaga para reintentar la transacción completa.
- La pausa por «Proponer cambio» de M9.3 (`CustomerNoticeService`) usa `handOff` directamente y no
  avisa: la decidió el propio propietario o el equipo.

## 9. Complementos: contact-photos, statistics, health, media

### 9.1 contact-photos

Fotos de perfil de Instagram (Messenger de forma opcional) mediante la User Profile API.
[contact-photos.service.ts](../../src/contact-photos/contact-photos.service.ts),
[meta-profile.client.ts](../../src/contact-photos/meta-profile.client.ts),
[contact-photo.select.ts](../../src/contact-photos/contact-photo.select.ts) (campos expuestos:
`{ url, expiresAt }`). No expone rutas.

**Variables:** `CONTACT_PHOTOS_ENABLED`, `CONTACT_PHOTOS_CHANNELS`, `CONTACT_PHOTOS_ACTIVE_DAYS`,
`CONTACT_PHOTOS_PER_MINUTE`.

**Puntos de atención:** Messenger responde con el error `100/33` a todos los PSID mientras la
aplicación de Meta no supere la revisión del permiso «Business Asset User Profile Access»; por ello
el canal por defecto es solo `INSTAGRAM`. Se guarda únicamente la URL firmada del CDN de Meta, que
caduca. WhatsApp no proporciona fotos. El ciclo completo se describe en el README raíz, sección
«Fotos de perfil».

### 9.2 statistics

Agregados para el panel (M12): [statistics.service.ts](../../src/statistics/statistics.service.ts) y
[statistics-period.ts](../../src/statistics/statistics-period.ts) (periodos `today`, `week` y `month`
en la zona del restaurante). Rutas `GET /statistics/reservations` y `GET /statistics/samanta`
(`?period=`, por defecto `month`), con acceso A, O, Op. Contrato:
[06-estadisticas.md](../frontend-api/06-estadisticas.md).

### 9.3 health

`GET /health`, pública, con `Cache-Control: no-store`
([health.service.ts](../../src/health/health.service.ts)). Ejecuta `SELECT 1` con un límite de 3 s y
responde 200 con `status: 'ok'` o 503 con `status: 'error'`. No comprueba Redis, Meta ni OpenAI. Es
el `HEALTHCHECK` de la imagen Docker. `GET /` ([app.controller.ts](../../src/app.controller.ts))
devuelve `Hello World!`.

### 9.4 media

Archivos subidos (hoy, las fotos del catálogo). [media.config.ts](../../src/media/media.config.ts)
(`MEDIA_DIR` y `MEDIA_PUBLIC_BASE_URL`), [media-files.ts](../../src/media/media-files.ts) (bytes
mágicos JPEG/PNG, `MAX_IMAGE_BYTES` y el patrón de nombres),
[media-storage.service.ts](../../src/media/media-storage.service.ts) (escritura atómica en
`MEDIA_DIR/catalog/<uuid>.<ext>`: archivo temporal y `rename`; borrado; reconoce sus propias URLs) y
[media.controller.ts](../../src/media/media.controller.ts). Lo importa `commercial`.

| Ruta | Acceso | Observación |
|---|---|---|
| `GET /media/catalog/:file` | Pública | Solo nombres generados por el backend, `<uuid>.jpg` o `<uuid>.png` (sin rutas ni listados); `Content-Type` por extensión, `Cache-Control: public, max-age=86400`, `X-Content-Type-Options: nosniff`; 404 si no existe |

**Puntos de atención:** Meta descarga de `MEDIA_PUBLIC_BASE_URL` cada foto que envía Samanta: en
producción debe ser https y pública (path `/media` en Dokploy) y `MEDIA_DIR` debe ser un volumen
persistente (`/app/uploads`). Las fotos no están en PostgreSQL: el respaldo de la base no las
incluye. La URL se guarda completa en `commercial_item_images.url`: si cambia
`MEDIA_PUBLIC_BASE_URL`, las fotos ya subidas conservan la anterior.

## 10. Infraestructura: common, config, database, dto

### 10.1 common

*Tabla 11. Componentes compartidos de `src/common`.*

| Archivo | Función |
|---|---|
| [filters/global-exception.filter.ts](../../src/common/filters/global-exception.filter.ts) | Filtro global (`APP_FILTER` en `CommonModule`). Registra solo errores 5xx con campos seguros y responde un 500 genérico. Traduce los errores 4xx de Express y body-parser (por ejemplo, cuerpo superior a 100 kB → 413) |
| [env-values.ts](../../src/common/env-values.ts) | `envValue`, `envFlag`, `envInteger`: lectura estricta de variables |
| [contact-normalization.ts](../../src/common/contact-normalization.ts) | Normalización de teléfono (E.164) y correo |
| [zoned-time.ts](../../src/common/zoned-time.ts) | `zonedTimeToUtc`: hora local del restaurante a instante UTC; rechaza fechas inexistentes |
| [crm-note.ts](../../src/common/crm-note.ts) | Prefijo `CRM: ` de las notas internas en `comments`; Samanta no las recibe |
| [constants/security.constants.ts](../../src/common/constants/security.constants.ts) | `PASSWORD_SALT_ROUNDS = 12` |
| [constants/system-users.constants.ts](../../src/common/constants/system-users.constants.ts) | `SAMANTA_USER_ID`, creado por la migración `20261108000000_samanta_auto` |

### 10.2 config

[production-env.ts](../../src/config/production-env.ts) contiene `assertProductionEnv`, que `main.ts`
invoca antes de crear la aplicación ([05-configuracion.md](05-configuracion.md), sección 2).
[config.module.ts](../../src/config/config.module.ts) es un módulo vacío que no se importa (su
importación está comentada en `app.module.ts`); el `ConfigModule` presente en `AppModule` es el de
`@nestjs/config`. La validación de cada módulo reside en su clase `*Config`.

### 10.3 database

[prisma.service.ts](../../src/database/prisma.service.ts) extiende `PrismaClient` y, en
`onModuleInit`, conecta y ejecuta `assertUtcDatabase`. [pg-adapter.ts](../../src/database/pg-adapter.ts)
añade `-c TimeZone=UTC` al parámetro `options` de `DATABASE_URL`. Todo cliente Prisma adicional
(scripts, seed, pruebas) debe crearse con `createPgAdapter`.

### 10.4 dto

[src/dto/](../../src/dto/) agrupa los DTO de class-validator de los módulos de negocio: usuarios,
inicio de sesión y contraseñas, configuración y horarios, catálogo, clientes, solicitudes de reserva,
reservas y estadísticas. Los DTO de mensajería y de Samanta residen en sus módulos
([messaging.dto.ts](../../src/messaging/messaging.dto.ts),
[outbound-message.dto.ts](../../src/messaging/outbound-message.dto.ts),
[samanta.dto.ts](../../src/samanta/samanta.dto.ts)). Los comandos internos de canal no usan DTO: se
validan en `validateInboundMessage`.
