# Modelo de datos

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 03 — Modelo de datos |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Generalidades](#1-generalidades)
2. [Modelos por dominio](#2-modelos-por-dominio)
3. [Relaciones](#3-relaciones)
4. [Estados y transiciones](#4-estados-y-transiciones)
5. [Migraciones](#5-migraciones)
6. [Datos iniciales (seed)](#6-datos-iniciales-seed)

## 1. Generalidades

La fuente de verdad es [prisma/schema.prisma](../../prisma/schema.prisma) junto con las migraciones
de [prisma/migrations/](../../prisma/migrations/). El cliente se genera en `generated/prisma/`
(`provider = "prisma-client"`, `moduleFormat = "cjs"`, característica en vista previa
`partialIndexes`). Los nombres de tabla son los definidos con `@@map` (minúsculas y plural). Las
fechas de las tablas de negocio son `timestamptz(3)` y se almacenan en UTC.

## 2. Modelos por dominio

*Tabla 1. Modelos agrupados por dominio.*

| Dominio | Modelos (tabla) | Observaciones |
|---|---|---|
| Acceso | `User` (users), `Role` (roles), `UserRole` (user_roles), `Session` (sessions), `PasswordResetToken` (password_reset_tokens) | Contraseñas con bcrypt; tokens de renovación y de recuperación solo como SHA-256 |
| Restaurante | `RestaurantConfig` (restaurant_configs), `RestaurantSchedule`, `RestaurantLanguage` | Una sola fila: `scope` único con el valor `GLOBAL` |
| Catálogo | `CommercialCategory`, `CommercialItem`, `CommercialItemVariant`, `CommercialItemImage`, `CommercialItemFaq`, `CommercialItemSchedule`, `PromotionDetail`, `EventDetail` | Importes `Decimal(10,2)`; `sourceKey` identifica los registros creados por el seed |
| Clientes | `Customer` (customers), `CustomerInterest`, `ContactProfilePhoto` | Identidad por teléfono, correo, BSUID de WhatsApp o identidad del proveedor |
| Mensajería | `Conversation`, `Message`, `MessageAttachment`, `MessagingOutbox`, `MessageStatusEvent`, `MessagingWebhookRejection` | Una conversación por cliente y canal |
| Samanta | `SamantaDraft` (samanta_drafts) | Borradores manuales y automáticos |
| Reservas | `ReservationRequest`, `ReservationRequestStatusHistory`, `Reservation`, `ReservationNote`, `ReservationRescheduleHistory` | Solicitud de reserva (`RES-…`) y reserva (`R-…`) |
| Correo | `InboundEmail` (inbound_emails), `MailboxCursor` (mailbox_cursors) | Resultado de cada aviso de la web; nunca se guarda el correo original |

## 3. Relaciones

### 3.1 Diagrama entidad-relación

El diagrama omite el detalle del catálogo, las sesiones y los tokens.

```mermaid
erDiagram
  Customer ||--o{ Conversation : "una por canal"
  Customer ||--o{ ReservationRequest : solicita
  Customer ||--o{ Reservation : tiene
  Customer ||--o| ContactProfilePhoto : foto
  Customer ||--o{ InboundEmail : "origen web"
  Conversation ||--o{ Message : contiene
  Conversation ||--o{ SamantaDraft : borradores
  Conversation ||--o{ ReservationRequest : "negociada en"
  Message ||--o| MessagingOutbox : "fila de outbox"
  Message ||--o{ MessageAttachment : adjuntos
  SamantaDraft }o--|| Message : "sourceMessage"
  SamantaDraft |o--o| Message : "outboundMessage"
  SamantaDraft |o--o| ReservationRequest : "propuesta utilizada"
  ReservationRequest |o--o| Message : "ownerMessage (M9.1)"
  ReservationRequest |o--o| Message : "customerNoticeMessage (M9.3)"
  ReservationRequest ||--o{ ReservationRequestStatusHistory : historial
  ReservationRequest |o--o| Reservation : "al aprobarse"
  ReservationRequest }o--o| CommercialItem : servicio
  Reservation ||--o{ ReservationNote : notas
  Reservation ||--o{ ReservationRescheduleHistory : reprogramaciones
  InboundEmail }o--o| ReservationRequest : crea
  InboundEmail |o--o| Message : "whatsappMessage"
  User ||--o{ UserRole : roles
  RestaurantConfig }o--o| User : "approvalResponsible (OWNER)"
```

*Figura 1. Diagrama entidad-relación resumido.*

### 3.2 Claves y restricciones relevantes

*Tabla 2. Claves y restricciones relevantes.*

| Modelo | Clave o restricción | Propósito |
|---|---|---|
| `Conversation` | Única `(customerId, channel)` | Una conversación por cliente y canal |
| `Conversation` | Única `(id, channel)` | Destino de la FK compuesta de `Message`: un mensaje no puede tener un canal distinto del de su conversación |
| `Conversation` / `Message` | `lastSequence` y única `(conversationId, sequence)` | Orden del historial independiente del reloj |
| `Message` | Única `(channel, externalMessageId)` | Eliminación de duplicados de webhooks |
| `Message` | Única `(conversationId, idempotencyKey)` | Eliminación de duplicados de mensajes salientes |
| `Customer` | Únicas `normalizedPhone`, `normalizedEmail`, `whatsappUserId` y `(sourceChannel, providerAccountId, externalContactId)` | Identidad del cliente; `CHECK customers_contact_check` exige algún dato de contacto |
| `ReservationRequest` | Únicas `code`, `externalReference`, `ownerMessageId`, `customerNoticeMessageId` | Código interno, código `SM-…` de la web, un solo envío al propietario y un solo aviso al cliente |
| `Reservation` | Única `reservationRequestId` | Una reserva como máximo por solicitud, también con aprobaciones concurrentes |
| `SamantaDraft` | Única `reservationRequestId`; única `(conversationId, idempotencyKey)` | Un resumen confirmado crea como máximo una solicitud |
| `InboundEmail` | Única `(mailbox, uidValidity, uid)` | Un registro por correo leído |
| `MessageStatusEvent` | Única `(channel, providerAccountId, externalMessageId, status, occurredAt)` | Eliminación de duplicados de recibos |

En un mensaje **entrante**, `recipientPhone` y `recipientExternalId` almacenan el remitente; en un
mensaje saliente, el destinatario.

El usuario de sistema de Samanta (`00000000-0000-4000-8000-00000000a0a1`) es inactivo, carece de
roles y lo crea la migración `20261108000000_samanta_auto`. Firma las respuestas automáticas, los
mensajes al propietario y los avisos al cliente.

Política de borrado: la mayoría de las relaciones usan `onDelete: Restrict`. Las excepciones son
las sesiones, tokens y roles de un usuario (`Cascade`), los componentes de un elemento del catálogo
(`Cascade`), `ContactProfilePhoto` respecto de su cliente (`Cascade`) y los responsables asignados
(`SetNull`).

Las migraciones añaden restricciones que Prisma no modela: alrededor de 60 restricciones `CHECK`
(por ejemplo `reservation_requests_ready_check`, `reservation_request_status_history_change_check`
o `messages_reply_inbound_check`) y dos secuencias, `reservation_request_code_seq` y
`reservation_code_seq`. Pueden localizarse con `grep -n CHECK prisma/migrations/*/migration.sql`.

## 4. Estados y transiciones

### 4.1 Solicitud de reserva (`ReservationRequestStatus`)

```mermaid
stateDiagram-v2
  [*] --> INCOMPLETE_DATA: creación sin fecha o personas
  [*] --> READY_TO_SEND: creación completa
  INCOMPLETE_DATA --> READY_TO_SEND: edición completa los datos
  READY_TO_SEND --> INCOMPLETE_DATA: edición retira datos
  INCOMPLETE_DATA --> CANCELLED: cancelación
  READY_TO_SEND --> CANCELLED: cancelación
  READY_TO_SEND --> SENT_TO_OWNER: M9.1 encola el envío (SYSTEM)
  SENT_TO_OWNER --> WAITING_RESPONSE: WhatsApp aceptó el mensaje
  SENT_TO_OWNER --> READY_TO_SEND: envío FAILED o UNKNOWN
  WAITING_RESPONSE --> READY_TO_SEND: envío FAILED o UNKNOWN
  READY_TO_SEND --> ACCEPTED: aprobación (USER u OWNER)
  SENT_TO_OWNER --> ACCEPTED: aprobación
  WAITING_RESPONSE --> ACCEPTED: aprobación
  INCOMPLETE_DATA --> REJECTED: rechazo
  READY_TO_SEND --> REJECTED: rechazo
  SENT_TO_OWNER --> REJECTED: rechazo
  WAITING_RESPONSE --> REJECTED: rechazo
  READY_TO_SEND --> MODIFICATION_REQUESTED: propietario propone cambio
  SENT_TO_OWNER --> MODIFICATION_REQUESTED
  WAITING_RESPONSE --> MODIFICATION_REQUESTED
```

*Figura 2. Transiciones de la solicitud de reserva implementadas en el código.*

*Tabla 3. Reglas de la solicitud de reserva.*

| Regla | Implementación |
|---|---|
| `INCOMPLETE_DATA` o `READY_TO_SEND` según existan fecha y número de personas | `requestCompleteness` en [reservation-rules.ts](../../src/reservations/reservation-rules.ts); reforzada por dos `CHECK` |
| Solo se editan o cancelan `INCOMPLETE_DATA` y `READY_TO_SEND` | `requireRequestEditable` |
| Se aprueban `READY_TO_SEND`, `SENT_TO_OWNER` y `WAITING_RESPONSE`, con fecha futura | `requireRequestApprovable`, `approveIn` |
| La aprobación crea la reserva `CONFIRMED` en la misma transacción | `ReservationRequestsService.approveIn` |
| Cada cambio de estado añade una fila a `reservation_request_status_history` con `actorType` (`USER`, `SAMANTA`, `OWNER`, `SYSTEM`) | `recordRequestStatusChange` |

Estados sin implementación: ningún código escribe `RENEGOTIATING` (renegociación, M10, pendiente).
`MODIFICATION_REQUESTED` no tiene transición de salida en el código actual: la API no permite
editar, cancelar, aprobar ni rechazar una solicitud en ese estado.

### 4.2 Reserva (`ReservationStatus`)

*Tabla 4. Transiciones de la reserva (`requireReservationTransition`).*

| Estado de origen | Estados de destino |
|---|---|
| `CONFIRMED` | `UPCOMING`, `IN_SERVICE`, `CANCELLED`, `NO_SHOW` |
| `UPCOMING` | `IN_SERVICE`, `CANCELLED`, `NO_SHOW` |
| `RESCHEDULED` | `CONFIRMED`, `UPCOMING`, `IN_SERVICE`, `CANCELLED`, `NO_SHOW` |
| `IN_SERVICE` | `COMPLETED` |

`RESCHEDULED` no se asigna directamente: lo establece el cambio de `reservationAt`
(`PATCH /reservations/:id` o `/reschedule`), que además registra
`reservation_reschedule_history`. `IN_SERVICE` y `NO_SHOW` exigen que haya llegado la hora. Solo se
editan las reservas `CONFIRMED`, `UPCOMING` y `RESCHEDULED`.

### 4.3 Mensaje (`MessageStatus`)

```mermaid
stateDiagram-v2
  state Entrante {
    [*] --> RECEIVED
    RECEIVED --> PROCESSING: worker reclama (lease de 60 s)
    PROCESSING --> PROCESSED
    PROCESSING --> RECEIVED: error temporal
    PROCESSING --> FAILED: inválido o 5 intentos
  }
  state Saliente {
    [*] --> QUEUED
    QUEUED --> SENDING: worker reclama
    QUEUED --> FAILED: inválido, ventana cerrada o plantilla caducada
    SENDING --> SENT: Meta devuelve identificador
    SENDING --> QUEUED: 429 (reintento)
    SENDING --> FAILED: rechazo 4xx
    SENDING --> UNKNOWN: tiempo agotado, 5xx o lease vencido
    SENT --> DELIVERED
    DELIVERED --> READ
  }
```

*Figura 3. Estados del mensaje entrante y saliente.*

Los recibos de entrega se aplican con `nextDeliveryStatus`
([message-status.service.ts](../../src/messaging/message-status.service.ts)): `READ` es definitivo;
`DELIVERED` solo avanza a `READ`; un recibo `DELIVERED` o `READ` prevalece sobre `FAILED` o
`UNKNOWN`. Un recibo de un mensaje todavía `QUEUED` o no localizado se aplaza 60 s.

### 4.4 Outbox (`MessagingOutboxStatus`)

`PENDING` → `PUBLISHED` (publicado en BullMQ) → `COMPLETED` o `FAILED`. Vuelve a `PENDING` ante un
error temporal o una respuesta 429.

### 4.5 Borrador de Samanta (`SamantaDraftStatus`, `SamantaDraftMode`)

*Tabla 5. Ciclo de vida del borrador de Samanta.*

| Modo | Recorrido |
|---|---|
| `MANUAL` | `GENERATING` → `READY` → `APPROVED` (encola el mensaje) o `REJECTED`. `READY` → `STALE` ante actividad nueva, pausa, caducidad (15 min) o cambio del conocimiento. `GENERATING` → `FAILED` por error de OpenAI o `AI_GENERATION_EXPIRED` |
| `AUTO` | `SCHEDULED` (espera `SAMANTA_AUTO_DELAY_MS`) → `GENERATING` → `APPROVED` (enviado y firmado por Samanta) o `READY` (modo sombra). `SCHEDULED` → `STALE` si llega otro mensaje, se pausa la conversación o una persona respondió. `SCHEDULED`/`GENERATING` → `FAILED` con `errorCode` `AUTO_*` o `AI_*`, en general con traspaso a una persona |

`reservationOutcome` registra el resultado de la acción de reserva (`PROPOSED`, `CREATED`,
`ALREADY_REGISTERED`, `ALREADY_DECIDED`, `MISSING_DATA`, `INVALID_DATE`, `PAST_DATE`,
`INVALID_PEOPLE`, `UNKNOWN_SERVICE`, `NO_PROPOSAL`) y `reservationProposal`, el resumen validado.

### 4.6 Otros estados

*Tabla 6. Otros enums de estado.*

| Enum | Valores | Origen de los cambios |
|---|---|---|
| `AssistantPauseReason` | `MANUAL`, `OPERATOR_REPLIED`, `SAMANTA_HANDOFF` | Pausa desde la API o conversación del propietario; respuesta de un operador con el modo automático activo; traspaso de Samanta a una persona |
| `ContactPhotoStatus` | `PENDING`, `AVAILABLE`, `NO_PHOTO`, `EXPIRED`, `UNAVAILABLE`, `FAILED` | `ContactPhotosService`. `AVAILABLE` → `EXPIRED` al caducar la URL de Meta |
| `CustomerStatus` | `NEW`, `INTERESTED`, `IN_CONVERSATION`, `REQUESTED_RESERVATION`, `CONFIRMED`, `REJECTED`, `LOST`, `RECURRENT` | Manual (`PATCH /customers/:id/status`). Automático: `REQUESTED_RESERVATION` cuando Samanta o la web crean una solicitud de reserva de un cliente en `NEW`, `INTERESTED` o `IN_CONVERSATION` |
| `ContactChannel` | `WHATSAPP`, `FACEBOOK` (Messenger), `INSTAGRAM`, `WEBSITE`, `PHONE`, `EMAIL`, `OTHER` | |
| `InboundEmailStatus` | `IMPORTED`, `SKIPPED`, `FAILED` | Importador de correo, con `errorCode` y `contactError` |
| `CommercialApprovalStatus` | `DRAFT`, `APPROVED`, `REJECTED` | Solo los elementos `APPROVED` y activos son visibles para Samanta |
| `MessageType` | `TEXT`, `IMAGE`, `FILE`, `OTHER` | Solo `TEXT` se envía |

## 5. Migraciones

### 5.1 Inventario

El repositorio contiene 23 migraciones, desde `20260730051341_init_auth` hasta
`20261115000000_contact_profile_photos` (relación cronológica en
[09-control-de-cambios.md](09-control-de-cambios.md)). Todas son aditivas salvo
`20261103000000_utc_timestamps`, que corrige datos: desplaza las fechas almacenadas antes de usar
sesiones UTC. Esa migración solo debe aplicarse con `prisma migrate deploy` (su ejecución manual
adicional corregiría las fechas dos veces) y la aplicación no arranca sin ella
(`assertUtcDatabase`).

### 5.2 Creación de una migración

1. Modificar `prisma/schema.prisma`.
2. En una base de desarrollo, ejecutar `npx prisma migrate dev --name <nombre>` y revisar el
   `migration.sql` generado.
3. Añadir manualmente en ese archivo lo que Prisma no genera: restricciones `CHECK`, secuencias y
   datos iniciales (como el usuario de Samanta), con `IF NOT EXISTS` u `ON CONFLICT DO NOTHING`
   cuando corresponda.
4. Ejecutar `npx prisma generate` para actualizar `generated/prisma/`.
5. Verificar que el SQL se ejecuta tal cual con el cliente `pg`: las pruebas de integración aplican
   cada `migration.sql` en orden sobre una base temporal, sin la CLI de Prisma
   ([06-pruebas.md](06-pruebas.md)).

El archivo `schema.prisma` no sigue el formato de `prisma format`; ejecutar esa orden reescribe el
archivo completo y dificulta la revisión de cambios.

### 5.3 Aplicación de migraciones

- **Contenedor:** [docker/entrypoint.sh](../../docker/entrypoint.sh) ejecuta
  `./node_modules/.bin/prisma migrate deploy` en cada arranque, salvo con `RUN_MIGRATIONS=false`
  ([01-arquitectura.md](01-arquitectura.md), figura 2). Usa [prisma.config.ts](../../prisma.config.ts)
  (esquema, carpeta de migraciones y `DATABASE_URL`).
- **Manual:** con el backend detenido, `npx prisma migrate deploy`.
- Antes de desplegar una versión con migraciones nuevas debe obtenerse una copia de seguridad de la
  base ([despliegue-dokploy.md](../despliegue-dokploy.md), sección 8). No existen migraciones de
  reversión: volver a una versión anterior exige restaurar la copia.

## 6. Datos iniciales (seed)

### 6.1 Ejecución

[prisma/seed.ts](../../prisma/seed.ts) se ejecuta con `npx prisma db seed` (que invoca
`tsx prisma/seed.ts`, según `prisma.config.ts`) o, en el contenedor, con
`node dist/prisma/seed.js`. Es idempotente.

*Tabla 7. Pasos del seed.*

| Paso | Acción |
|---|---|
| 1 | `upsert` de los cuatro roles (`ADMIN`, `OWNER`, `OPERATOR`, `SUPPORT`) por `code` |
| 2 | `upsert` del administrador por `ADMIN_EMAIL` (por defecto `admin@eyaqsystems.com`) con `ADMIN_PASSWORD` (por defecto `ChangeMe123!`). Si el usuario ya existe, su contraseña no se modifica |
| 3 | Asignación del rol `ADMIN` |
| 4 | `seedCommercialCatalog` ([seed-commercial-catalog.ts](../../prisma/seed-commercial-catalog.ts), datos en [commercial-catalog.data.ts](../../prisma/data/commercial-catalog.data.ts)): 16 categorías y 86 elementos por `sourceKey`, con `update: {}` para no sobrescribir ediciones posteriores. Los elementos se crean en estado `DRAFT`: Samanta no los considera hasta su aprobación |

### 6.2 Puntos de atención

- El seed no crea `RestaurantConfig`; debe registrarse desde el CRM (`PUT /restaurant-config`).
- Una variable `ADMIN_EMAIL` definida pero vacía no activa el valor por defecto: el código evalúa
  `process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? 'admin@…'` y una cadena vacía no es `null`. Lo
  mismo ocurre con `ADMIN_PASSWORD`. Ambas deben definirse con valor o eliminarse del entorno antes
  de ejecutar el seed.
- El seed crea su propio `PrismaClient` con `createPgAdapter`, igual que la aplicación.

Los datos de demostración de mensajería (solo en local) se generan con
[scripts/seed-messaging-demo.ts](../../scripts/seed-messaging-demo.ts), que exige
`ALLOW_MESSAGING_DEMO=true` y PostgreSQL en `localhost` ([messaging-postman.md](../messaging-postman.md)).
