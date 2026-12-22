# Arquitectura del backend

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 01 — Arquitectura del backend |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Resumen](#1-resumen)
2. [Diagrama de componentes](#2-diagrama-de-componentes)
3. [Procesos en segundo plano](#3-procesos-en-segundo-plano)
4. [Integraciones externas](#4-integraciones-externas)
5. [Arranque de la aplicación](#5-arranque-de-la-aplicación)
6. [Decisiones de diseño](#6-decisiones-de-diseño)
7. [Estructura del repositorio](#7-estructura-del-repositorio)

## 1. Resumen

El backend bk-crm es una aplicación NestJS 11 que expone una API HTTP y, en el mismo proceso,
ejecuta los trabajos en segundo plano. El detalle de cada módulo se encuentra en
[02-modulos.md](02-modulos.md) y los recorridos paso a paso en [04-flujos.md](04-flujos.md).

*Tabla 1. Componentes principales.*

| Componente | Función |
|---|---|
| Aplicación NestJS 11 (`node dist/src/main`) | API REST en el puerto `PORT` (3000), webhooks de Meta y temporizadores internos |
| PostgreSQL 18 con Prisma 7.10 (`@prisma/adapter-pg`) | Fuente de verdad de todos los datos, incluido el estado de cada mensaje |
| Redis 7 con BullMQ | Transporte de los trabajos de mensajería. Si Redis pierde un trabajo, el outbox transaccional de PostgreSQL lo vuelve a publicar |
| Integraciones externas | WhatsApp Cloud API, Messenger e Instagram (Graph API de Meta), OpenAI (Responses API), IMAP del buzón del restaurante y Resend |
| Clientes HTTP | El frontend ft-crm (Next.js) llama a través de su BFF por la red interna. Meta llama a `/webhooks/*`; `/media/*` sirve en público, sin token, las fotos del catálogo que Meta descarga al enviarlas. Son las dos únicas rutas publicadas en Dokploy ([despliegue-dokploy.md](../despliegue-dokploy.md), sección 2) |

## 2. Diagrama de componentes

```mermaid
flowchart LR
  subgraph Externos
    FT["ft-crm (BFF Next.js)"]
    META["Meta Graph API<br/>WhatsApp / Messenger / Instagram"]
    OAI["OpenAI Responses API"]
    IMAP["Buzón IMAP del restaurante"]
    RES["Resend"]
  end

  subgraph bk-crm["Proceso bk-crm (NestJS)"]
    API["Controladores REST"]
    WH["Webhooks<br/>/webhooks/whatsapp|messenger|instagram"]
    ING["MessagesService<br/>(ingestión común)"]
    DISP["MessagingOutboxService<br/>(dispatcher, cada 2 s)"]
    WIN["Worker messaging-inbound<br/>MessageProcessorService"]
    WOUT["Worker messaging-outbound<br/>OutboundMessagesService"]
    SAM["SamantaAutoService<br/>(temporizador)"]
    OWN["OwnerApprovalService<br/>(temporizador)"]
    REP["OwnerReplyService<br/>(dentro del worker)"]
    MAIL["EmailImportService<br/>(temporizador IMAP)"]
    PHO["ContactPhotosService<br/>(temporizador)"]
  end

  PG[("PostgreSQL")]
  RD[("Redis / BullMQ")]

  FT -->|JWT| API
  META -->|firma X-Hub-Signature-256| WH
  WH --> ING --> PG
  DISP -->|lee outbox| PG
  DISP -->|publica jobId| RD
  RD --> WIN
  RD --> WOUT
  WIN --> REP
  WIN -->|programa borrador AUTO| PG
  SAM -->|genera| OAI
  SAM -->|encola respuesta| PG
  OWN -->|encola plantilla o texto| PG
  WOUT -->|POST /messages| META
  MAIL --> IMAP
  MAIL --> PG
  PHO -->|User Profile API| META
  API --> PG
  API -->|recuperación de contraseña| RES
```

*Figura 1. Componentes del backend y sus dependencias externas.*

## 3. Procesos en segundo plano

Todos los procesos se ejecutan dentro del mismo proceso Node. No existen procesos auxiliares ni
tareas programadas del sistema operativo.

*Tabla 2. Procesos en segundo plano.*

| Proceso | Clase | Cadencia | Condición de arranque | Función |
|---|---|---|---|---|
| Dispatcher del outbox | [MessagingOutboxService](../../src/messaging/messaging-outbox.service.ts) | Cada 2 s | `MESSAGING_ENABLED=true` | Reserva hasta 50 filas `PENDING`/`PUBLISHED` de `messaging_outbox` con un lease y las publica en BullMQ. Al final de cada pasada ejecuta `MessageStatusService.reconcileOnce()` |
| Worker de entrada | [MessagingQueueService](../../src/messaging/messaging-queue.service.ts) → [MessageProcessorService](../../src/messaging/message-processor.service.ts) | BullMQ, concurrencia 4 | `MESSAGING_ENABLED=true` | Marca el mensaje entrante `PROCESSED` y, en la misma transacción, invoca el manejador de respuestas del propietario (M9.2) y después el de Samanta |
| Worker de salida | `MessagingQueueService` → [OutboundMessagesService.process](../../src/messaging/outbound-messages.service.ts) | BullMQ, concurrencia 4 | `MESSAGING_ENABLED=true` | Envía el mensaje al proveedor fuera de toda transacción y registra `SENT`, `FAILED` o `UNKNOWN` |
| Reconciliación de estados | [MessageStatusService](../../src/messaging/message-status.service.ts) | En cada pasada del dispatcher | `MESSAGING_ENABLED=true` | Aplica los recibos `DELIVERED`, `READ` y `FAILED` guardados en `message_status_events` |
| Samanta automática | [SamantaAutoService](../../src/samanta/samanta-auto.service.ts) | `SAMANTA_AUTO_POLL_MS` (250 ms) | `SAMANTA_AUTO_ENABLED=true` y `MESSAGING_ENABLED=true` | Reclama los borradores `AUTO` vencidos, llama a OpenAI y encola la respuesta |
| Envío al propietario (M9.1) | [OwnerApprovalService](../../src/owner-approval/owner-approval.service.ts) | Primera pasada a los 5 s; después `OWNER_APPROVAL_POLL_SECONDS` (15 s) | `OWNER_APPROVAL_ENABLED=true` y `MESSAGING_ENABLED=true` | Sigue los envíos ya encolados (`reconcile`) y envía las solicitudes de reserva nuevas (`dispatch`) |
| Importación de correo | [EmailImportService](../../src/email/email-import.service.ts) | Primera pasada a los 5 s; después `EMAIL_POLL_SECONDS` (60 s) | `EMAIL_ENABLED=true` | Lee por IMAP los avisos «Nueva reserva SM-…» y crea solicitudes de reserva |
| Fotos de perfil | [ContactPhotosService](../../src/contact-photos/contact-photos.service.ts) | Cada 5 s | `CONTACT_PHOTOS_ENABLED=true` | Consulta la foto de perfil de los clientes de Instagram (y de Messenger, de forma opcional) |

Los temporizadores siguen un patrón común:

- Se crean con `setInterval(...).unref()` en `onModuleInit`. En `onModuleDestroy` se detienen y se
  espera la pasada en curso. `main.ts` invoca `app.enableShutdownHooks()` para que esto ocurra al
  recibir SIGTERM.
- Un campo `running` impide que dos pasadas del mismo proceso se solapen.
- Cada pasada captura sus errores y registra únicamente un código (`OWNER_APPROVAL_UNAVAILABLE`,
  `SAMANTA_AUTO_UNAVAILABLE`, `CONTACT_PHOTOS_UNAVAILABLE`, `MESSAGING_DISPATCH_UNAVAILABLE`, etc.).

## 4. Integraciones externas

*Tabla 3. Integraciones externas.*

| Sistema | Uso | Código | Credencial |
|---|---|---|---|
| WhatsApp Cloud API | Webhook entrante; envío de texto y plantillas | [whatsapp.adapter.ts](../../src/whatsapp/whatsapp.adapter.ts) | `WHATSAPP_ACCESS_TOKEN`; webhook: `META_APP_SECRET` |
| Messenger | Webhook entrante; envío de texto; nombre del remitente | [messenger.adapter.ts](../../src/messenger/messenger.adapter.ts) | `MESSENGER_PAGE_ACCESS_TOKEN`; webhook: `META_APP_SECRET` |
| Instagram | Webhook entrante; envío de texto; nombre y usuario | [instagram.adapter.ts](../../src/instagram/instagram.adapter.ts) | `INSTAGRAM_ACCESS_TOKEN` (opcional: sin él solo recibe); webhook: `META_APP_SECRET` |
| Meta User Profile API | Fotos de perfil | [meta-profile.client.ts](../../src/contact-photos/meta-profile.client.ts) | Tokens de Instagram y Messenger |
| OpenAI | Respuestas de Samanta (`POST /v1/responses`, `store: false`, salida JSON con esquema estricto) | [samanta.provider.ts](../../src/samanta/samanta.provider.ts) | `OPENAI_API_KEY` |
| IMAP (cPanel) | Lectura sin modificar el buzón (`EXAMINE` y `BODY.PEEK`) | [mailbox-reader.ts](../../src/email/mailbox-reader.ts) | `EMAIL_USER`, `EMAIL_PASSWORD` |
| Resend | Correo de recuperación de contraseña | [resend-mail.service.ts](../../src/auth/mail/resend-mail.service.ts) | `RESEND_API_KEY` |

Las llamadas HTTP salientes usan `fetch` nativo con `redirect: 'error'` y un tiempo límite: 15 s
en el envío de Meta (`AbortSignal.timeout(15000)`) y `SAMANTA_TIMEOUT_MS` para toda la respuesta de
OpenAI, rondas de herramientas incluidas.

## 5. Arranque de la aplicación

### 5.1 Secuencia

1. El contenedor ejecuta `prisma migrate deploy`, salvo que `RUN_MIGRATIONS=false`
   ([docker/entrypoint.sh](../../docker/entrypoint.sh), figura 2).
2. Se ejecuta `node dist/src/main`. Al importar `AppModule`, `ConfigModule.forRoot({ envFilePath:
   '.env' })` carga `.env` si existe. En la imagen no existe: las variables proceden del entorno.
3. `assertProductionEnv(process.env)` ([production-env.ts](../../src/config/production-env.ts))
   detiene el arranque en producción ante valores de desarrollo
   ([05-configuracion.md](05-configuracion.md), sección 2).
4. `NestFactory.create(AppModule, { rawBody: true })`. Los constructores de las clases `*Config`
   validan sus variables y lanzan una excepción ante un valor inválido.
5. `PrismaService.onModuleInit` conecta y ejecuta `assertUtcDatabase`: la aplicación no arranca si
   la sesión de PostgreSQL no está en UTC o si falta la migración `20261103000000_utc_timestamps`.
6. Los servicios con temporizador arrancan en su `onModuleInit` según sus indicadores.
7. Se registra el `ValidationPipe` global (`whitelist`, `forbidNonWhitelisted`, `transform`), se
   configura `trust proxy` según `TRUST_PROXY` y se ejecuta `app.listen(PORT)`.

![Figura 2. Script de arranque del contenedor](img/codigo/entrypoint.png)

*Figura 2. Script de arranque del contenedor — fuente: [docker/entrypoint.sh](../../docker/entrypoint.sh)*

### 5.2 Composición de módulos

`AppModule` importa todos los módulos funcionales. El orden de importación no define dependencias:
estas se resuelven por los `imports` de cada módulo ([02-modulos.md](02-modulos.md), sección 1).

![Figura 3. Módulo raíz de la aplicación](img/codigo/app-module.png)

*Figura 3. Módulo raíz de la aplicación — fuente: [src/app.module.ts](../../src/app.module.ts)*

### 5.3 Imagen Docker

El [Dockerfile](../../Dockerfile) construye en dos etapas sobre `node:24-bookworm-slim`, genera el
cliente Prisma durante la construcción, fija `NODE_ENV=production` y define un `HEALTHCHECK` contra
`GET /health`. La comprobación de salud solo verifica PostgreSQL; no verifica Redis ni los
proveedores externos.

## 6. Decisiones de diseño

### 6.1 Outbox transaccional

Cada mensaje, entrante o saliente, se guarda en `messages` junto con su fila en `messaging_outbox`
dentro de la misma transacción. Ninguna transacción publica en Redis. El dispatcher lee el outbox
cada 2 s y publica en BullMQ. En consecuencia:

- Con Redis no disponible, la fila permanece `PENDING` con `lastErrorCode = 'QUEUE_UNAVAILABLE'` y
  se reintenta con espera exponencial (máximo 60 s).
- Tras publicarse, la fila pasa a `PUBLISHED` con `availableAt` a 10 s. Si el trabajo se pierde, el
  dispatcher lo publica de nuevo; `MessagingQueueService.publish` reintenta un trabajo `failed` o
  `completed` con el mismo `jobId`.
- La fila pasa a `COMPLETED` o `FAILED` cuando el mensaje alcanza un estado terminal.

El diseño original se describe en [messaging-core-design.md](../messaging-core-design.md).

### 6.2 Idempotencia

Ninguna operación depende de que Redis o Meta entreguen «exactamente una vez». La garantía procede
de claves únicas en PostgreSQL y de `jobId` deterministas (`inbound-<messageId>`,
`outbound-<messageId>`). La relación completa de claves figura en
[07-convenciones.md](07-convenciones.md), sección 2.

### 6.3 Envíos con resultado incierto

Si Meta no responde (tiempo agotado, error de red, 5xx o 408), el mensaje queda `UNKNOWN` y no se
reintenta, porque pudo haberse entregado. Solo un 429 explícito (`ChannelSendError('retry')`)
devuelve el mensaje a la cola. Un mensaje que permanece en `SENDING` con el lease vencido (worker
interrumpido) también pasa a `UNKNOWN`.

### 6.4 Ventana de 24 horas de Meta

WhatsApp, Messenger e Instagram solo admiten texto libre si el cliente escribió en las últimas 24 h
(`SERVICE_WINDOW_MS`). El backend lo comprueba al encolar (`replyTarget`) y al enviar (`process`),
buscando un mensaje `INBOUND` del mismo destinatario con `occurredAt` dentro de la ventana.

- Fuera de la ventana solo se envía una plantilla aprobada de WhatsApp (`queueTemplateMessage`).
  Las plantillas no comprueban la ventana, pero caducan: una plantilla que continúa en cola 6 h
  después (`TEMPLATE_TTL_MS`) falla con `<CANAL>_TEMPLATE_EXPIRED`.
- Messenger e Instagram no disponen de plantillas: con la ventana cerrada no es posible escribir.
- Samanta comprueba la ventana antes de incurrir en una llamada facturable a OpenAI
  (`assertCanReply`).

### 6.5 Llamadas externas fuera de las transacciones

Las transacciones son `Serializable` y se reintentan ante conflictos de serialización (P2034).
Por ello ninguna llamada a Meta u OpenAI se realiza dentro de una transacción: se reserva el
trabajo en una transacción, se invoca al proveedor y se registra el resultado en otra
([07-convenciones.md](07-convenciones.md), sección 1).

### 6.6 Puentes entre módulos

`SamantaModule` y `OwnerApprovalModule` importan `MessagingModule`, pero el worker de mensajería
necesita invocarlos. Para evitar la dependencia circular, mensajería declara dos proveedores sin
lógica, [AssistantBridge](../../src/messaging/assistant-bridge.ts) y
[OwnerReplyBridge](../../src/messaging/owner-reply-bridge.ts), en los que cada servicio se registra
durante su `onModuleInit` (`bridge.handler = this`).

### 6.7 Samanta no confirma reservas

El modelo de lenguaje solo propone. El backend valida los datos, redacta textos fijos
([samanta-reservations.ts](../../src/samanta/samanta-reservations.ts), constante `replies`) y crea la
solicitud de reserva a partir del resumen almacenado, nunca a partir del texto del modelo. El único
texto que comunica una reserva confirmada es el aviso de aceptación, que se encola en la misma
transacción que crea la reserva.

### 6.8 Fechas en UTC

`@prisma/adapter-pg` envía las fechas sin zona horaria. Toda conexión se abre con `TimeZone=UTC`
([pg-adapter.ts](../../src/database/pg-adapter.ts)) y la aplicación se niega a arrancar si no es
así. Las fechas locales del restaurante se calculan con `RestaurantConfig.timeZone`
([zoned-time.ts](../../src/common/zoned-time.ts)).

### 6.9 Una sola réplica

Los temporizadores se protegen con bloqueos de fila (`SELECT … FOR UPDATE`), leases y claves
únicas, de modo que dos instancias no duplican envíos. No obstante, el despliegue previsto es de una
réplica ([despliegue-dokploy.md](../despliegue-dokploy.md), sección 2). Parte del estado reside en
la memoria del proceso: los avisos `warnOnce` y el mapa `retryAt` de `OwnerApprovalService`, la
pausa por error de autenticación de `EmailImportService` y la pausa por límite de
`ContactPhotosService`.

### 6.10 Validación del entorno

Con `NODE_ENV=production` (fijado por la imagen) el arranque falla ante secretos débiles o
direcciones de desarrollo. Además, cada módulo opcional valida sus variables únicamente cuando está
activado: una función desactivada no impide el arranque ([05-configuracion.md](05-configuracion.md)).

## 7. Estructura del repositorio

*Tabla 4. Estructura del repositorio.*

| Ruta | Contenido |
|---|---|
| `src/` | Código de la aplicación, un directorio por módulo ([02-modulos.md](02-modulos.md)) |
| `src/dto/` | DTO compartidos de los módulos de negocio (class-validator) |
| `prisma/schema.prisma` | Modelo de datos ([03-modelo-de-datos.md](03-modelo-de-datos.md)) |
| `prisma/migrations/` | 23 migraciones SQL aplicadas con `prisma migrate deploy` |
| `prisma/seed.ts` | Roles, administrador inicial y catálogo comercial |
| `generated/prisma/` | Cliente Prisma generado con `npx prisma generate`; excluido de git |
| `test/` | Pruebas de integración ([06-pruebas.md](06-pruebas.md)) |
| `scripts/seed-messaging-demo.ts` | Datos de demostración de mensajería, solo en local (`ALLOW_MESSAGING_DEMO=true`) |
| `Dockerfile`, `docker/entrypoint.sh` | Imagen de producción |
| `compose.yaml` | Redis para desarrollo local ([redis-docker.md](../redis-docker.md)) |
