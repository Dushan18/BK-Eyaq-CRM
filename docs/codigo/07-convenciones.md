# Convenciones del código

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 07 — Convenciones del código |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Transacciones y concurrencia](#1-transacciones-y-concurrencia)
2. [Idempotencia](#2-idempotencia)
3. [Manejo de errores](#3-manejo-de-errores)
4. [Códigos de log](#4-códigos-de-log)
5. [Seguridad](#5-seguridad)
6. [Estilo y análisis estático](#6-estilo-y-análisis-estático)
7. [Incorporación de un módulo](#7-incorporación-de-un-módulo)
8. [Incorporación de un canal de mensajería](#8-incorporación-de-un-canal-de-mensajería)

## 1. Transacciones y concurrencia

### 1.1 Servicios de transacción

*Tabla 1. Servicios de transacción.*

| Servicio | Aislamiento | Reintentos | Traducción de errores |
|---|---|---|---|
| [MessagingTransactionService.run](../../src/messaging/messaging-transaction.service.ts) | `Serializable` | Hasta 5 intentos ante P2034; también ante P2002 si `retryUnique = true`. Espera de `10·(n+1)` ms más un componente aleatorio de hasta 10 ms | P2002/P2034 → 409; P2025 → 404; P2003/P2004 → 400 |
| [ReservationSupportService.transaction](../../src/reservations/reservation-support.service.ts) | `Serializable` | Hasta 3 intentos ante P2034 | P2034/P2002 → 409; P2025 → 404; P2003/P2004 → 400 |
| Bucles propios en `restaurant-config`, `customers` y `commercial` | `Serializable` | Acotados, ante P2034 (y P2002 en `customers`) | Excepciones HTTP del dominio |
| Transacción única en `users` y `password-reset` | `Serializable` | Sin reintento | P2034 → excepción HTTP del dominio (409 o 400) |

`prismaCode` reconoce como P2034 los conflictos de serialización (`40001`, `40P01`) también cuando
el adaptador `pg` los entrega anidados en `meta`, `cause` o `driverAdapterError`, o durante el
`COMMIT`.

### 1.2 Reglas

- **Sin llamadas externas dentro de una transacción.** Una transacción puede ejecutarse varias
  veces; una llamada a Meta u OpenAI no debe repetirse. El patrón es: reservar en una transacción,
  llamar fuera, registrar el resultado en otra (`OutboundMessagesService.process`,
  `SamantaService.generate`, `SamantaAutoService.answer`).
- **Bloqueos de fila explícitos** con `SELECT … FOR UPDATE` mediante `$queryRaw` sobre `messages`,
  `conversations` y `reservation_requests` antes de leer y decidir.
- **Leases con token (fencing).** Los trabajos se reservan con un token y una fecha de vencimiento
  (`processingToken`/`processingUntil` en `messages`, `leaseToken`/`leaseUntil` en
  `messaging_outbox` y `contact_profile_photos`). Toda actualización posterior se condiciona al
  mismo token (`updateMany … where processingToken = token`): un worker con un lease vencido no
  puede sobrescribir el trabajo de otro.
- **Métodos `…In(tx, …)`.** Los métodos que operan dentro de la transacción del llamador
  (`approveIn`, `rejectIn`, `queueOutboundMessage(…, tx)`, `CustomerNoticeService.decided`) realizan
  todas sus comprobaciones antes de la primera escritura. Así, una `HttpException` capturada por el
  llamador deja la transacción utilizable; en PostgreSQL, un error de base de datos la invalidaría.
- **Historial en la misma transacción.** Todo cambio de estado de una solicitud de reserva invoca
  `recordRequestStatusChange` con el estado leído en esa transacción.

## 2. Idempotencia

*Tabla 2. Claves de idempotencia.*

| Operación | Clave | Garantía |
|---|---|---|
| Webhook entrante | Única `(channel, externalMessageId)` | Un mensaje por evento de Meta |
| Trabajo BullMQ | `jobId` `inbound-<messageId>` / `outbound-<messageId>` | Un trabajo por mensaje |
| Mensaje de un operador | Cabecera `Idempotency-Key` (16–80 caracteres) → única `(conversationId, idempotencyKey)` | La repetición con los mismos datos devuelve el mismo mensaje; con datos distintos, 409 |
| Borrador manual de Samanta | `Idempotency-Key` → única `(conversationId, idempotencyKey)` en `samanta_drafts` | Una generación por clave |
| Aprobación de un borrador manual | `samanta-<draftId>` | Un envío por borrador |
| Borrador automático | `auto-<messageId>` (o `auto-<messageId>-r<marca>` al reanudar) | Una respuesta programada por mensaje |
| Respuesta automática | `samanta-auto-<draftId>` | Un envío por borrador |
| Envío al propietario | `owner-approval-<requestId>` y única `ownerMessageId` | Un envío por solicitud de reserva |
| Respuesta al propietario | `owner-reply-<messageId>` | Una respuesta por mensaje del propietario |
| Aviso al cliente | `decision-<requestId>-<decisión>` y única `customerNoticeMessageId` | Un aviso por solicitud de reserva |
| Aviso de traspaso al propietario | `handoff-<conversationId>-<assistantPausedAt en base 36>`, solo si `handOff` pausó la conversación | Un aviso por pausa `SAMANTA_HANDOFF` |
| Contacto de reserva web | `webres-<inboundEmailId>` | Un contacto por correo |
| Correo importado | Única `(mailbox, uidValidity, uid)`; única `externalReference` | Un registro por correo y una solicitud por código web |
| Reserva | Única `reservationRequestId` | Una reserva por solicitud |
| Recibo de entrega | Única `(channel, providerAccountId, externalMessageId, status, occurredAt)` | Un registro por recibo |

El prefijo `samanta-` está reservado al backend: el frontend no debe utilizarlo en sus claves
([frontend-api/README.md](../frontend-api/README.md)).

## 3. Manejo de errores

- Los servicios lanzan excepciones HTTP de NestJS con mensajes en español destinados al usuario.
- [GlobalExceptionFilter](../../src/common/filters/global-exception.filter.ts) devuelve las
  `HttpException` sin cambios y convierte cualquier otro error en un 500 genérico
  (`Ocurrió un error interno`). Solo registra los errores 5xx, en JSON con `timestamp`, `method`,
  ruta de la plantilla, `statusCode`, `errorName`, `userId` y `prismaCode`; nunca el mensaje ni la
  traza.
- Los workers de BullMQ sustituyen el error original por `MESSAGE_PROCESSING_TEMPORARY` o
  `MESSAGE_OUTBOUND_TEMPORARY` sin traza, porque BullMQ persiste los motivos de fallo en Redis.
- Los transportes clasifican el envío con `ChannelSendError` (`retry`, `failed`, `unknown`). Del
  cuerpo de error de Meta solo se conservan `httpStatus`, `code`, `error_subcode` e `is_transient`
  ([send-diagnostic.ts](../../src/messaging/send-diagnostic.ts)).
- `SamantaProviderError` usa códigos fijos: `AI_TIMEOUT`, `AI_UNAVAILABLE`, `AI_RATE_LIMITED`,
  `AI_QUOTA_EXCEEDED`, `AI_AUTH_FAILED`, `AI_MODEL_NOT_FOUND`, `AI_REQUEST_REJECTED`,
  `AI_INVALID_RESPONSE`, `AI_RESPONSE_TOO_LARGE`, y conserva los tokens facturados.
- Los errores de negocio de los flujos asíncronos se guardan como código en la fila afectada
  (`errorCode`, `lastErrorCode`, `customerNoticeError`, `contactError`, `ownerReplyOutcome`).

## 4. Códigos de log

Los procesos de segundo plano registran objetos JSON con un campo `code` y únicamente
identificadores internos, recuentos o códigos. Unos pocos avisos de infraestructura se registran
como texto plano (indicados como «texto»).

*Tabla 3. Códigos de log.*

| Código | Nivel | Origen | Significado |
|---|---|---|---|
| `MESSAGING_REDIS_UNAVAILABLE` | warn (texto) | MessagingQueueService | Error de conexión de una cola |
| `MESSAGING_WORKER_UNAVAILABLE` | warn (texto) | MessagingQueueService | Error de un worker |
| `MESSAGE_JOB_FAILED` | warn | MessagingQueueService | Intento fallido de un trabajo de entrada (`jobId`) |
| `MESSAGE_OUTBOUND_JOB_FAILED` | warn (texto) | MessagingQueueService | Intento fallido de un trabajo de salida |
| `MESSAGING_DISPATCH_UNAVAILABLE` | warn (texto) | MessagingOutboxService | Falló una pasada del dispatcher |
| `MESSAGING_PENDING_AGED` | warn | MessagingOutboxService | Fila del outbox con más de 5 min publicándose (`messageId`) |
| `<CANAL>_SEND_HTTP_ERROR` | warn | OutboundMessagesService | Error HTTP de Meta: `outcome`, `httpStatus`, `metaCode`, `metaSubcode` |
| `WHATSAPP_PHONE_IN_OTHER_CUSTOMER` | warn | CustomersService | El teléfono del remitente pertenece a otro cliente; no se traslada |
| `WHATSAPP_USER_ID_REPLACED` | warn | CustomersService | Se reemplazó el BSUID de un cliente identificado por teléfono |
| `WHATSAPP_USER_ID_IN_USE` | warn | CustomersService | Cambio de BSUID no aplicado: el nuevo ya pertenece a otro cliente |
| `WHATSAPP_EVENT_QUARANTINED`, `MESSENGER_EVENT_QUARANTINED`, `INSTAGRAM_EVENT_QUARANTINED` | warn | Servicios de webhook | Eventos inválidos en cuarentena (`count`) |
| `WHATSAPP_NAME_UNAVAILABLE`, `MESSENGER_NAME_UNAVAILABLE`, `INSTAGRAM_NAME_UNAVAILABLE` | warn | Servicios de webhook | No se pudo asignar el nombre de algún cliente nuevo |
| `MESSENGER_NAME_LOOKUP_FAILED`, `INSTAGRAM_NAME_LOOKUP_FAILED` | warn | Adaptadores | Falló la consulta del nombre en Graph |
| `SAMANTA_AUTO_REQUIRES_MESSAGING` | warn | SamantaAutoService | Modo automático activado sin `MESSAGING_ENABLED=true` |
| `SAMANTA_AUTO_UNAVAILABLE` | warn (texto) | SamantaAutoService | Falló una pasada |
| `SAMANTA_AUTO_CLAIM_FAILED` | warn | SamantaAutoService | Error al reclamar un borrador (`draftId`); queda `FAILED` |
| `SAMANTA_AUTO_FINISH_FAILED` | warn | SamantaAutoService | Error al registrar la respuesta; el borrador expirará y se traspasará |
| `SAMANTA_AUTO_REPLY` | log | SamantaAutoService | Respuesta automática: estado, `errorCode`, `intent`, tokens y `sinceMessageMs` |
| `SAMANTA_PROVIDER_FAILED` | warn | SamantaProvider | Tiempo agotado o error de red con OpenAI |
| `SAMANTA_PROVIDER_HTTP_ERROR` | warn | SamantaProvider | Error HTTP de OpenAI: código, tipo y `requestId` |
| `SAMANTA_PROVIDER_INVALID_RESPONSE` | warn | SamantaProvider | Respuesta que no cumple el esquema |
| `SAMANTA_PROVIDER_TIMING`, `SAMANTA_MENU_TOOLS` | log | SamantaProvider | Duración, rondas y herramientas usadas |
| `SAMANTA_TOOL_FAILED` | warn | SamantaCatalogService | Error de base de datos en una herramienta (`tool`) |
| `SAMANTA_IMAGE_NOT_QUEUED` | warn | samanta-drafts (`queueReplyImages`) | Una foto del catálogo no se encoló (`conversationId`, `itemId`, `status` HTTP); el texto sí salió |
| `MEDIA_PUBLIC_BASE_URL_MISSING` | warn | MediaConfig | Producción sin `MEDIA_PUBLIC_BASE_URL`: las fotos subidas tendrán una URL local que Meta no puede descargar |
| `OWNER_APPROVAL_REQUIRES_MESSAGING` | warn | OwnerApprovalService | M9.1 activado sin `MESSAGING_ENABLED=true` |
| `OWNER_APPROVAL_MODE` | log | OwnerApprovalService | Modo al arrancar: `TEMPLATE` o `TEXT_FALLBACK` |
| `OWNER_APPROVAL_WHATSAPP_DISABLED` | warn (una vez) | OwnerApprovalService | WhatsApp sin plantillas disponibles |
| `OWNER_APPROVAL_NOT_CONFIGURED` | warn (una vez) | OwnerApprovalService | Faltan `ownerWhatsappNumber` o `approvalResponsibleId` |
| `OWNER_APPROVAL_WINDOW_CLOSED` | warn (una vez) | OwnerApprovalService | Modo de texto con la ventana del propietario cerrada |
| `OWNER_APPROVAL_QUEUED` | log | OwnerApprovalService | Solicitud de reserva encolada para el propietario |
| `OWNER_APPROVAL_NOT_QUEUED` | warn | OwnerApprovalService | Error al encolar; reintento a los 10 min |
| `OWNER_APPROVAL_UNAVAILABLE` | warn | OwnerApprovalService | Falló una pasada |
| `OWNER_REPLY` | log | OwnerReplyService | Respuesta del propietario procesada: `outcome` y solicitud |
| `OWNER_REPLY_ANSWER_NOT_QUEUED` | warn | OwnerReplyService | No se pudo encolar la respuesta al propietario (la decisión se mantiene) |
| `CUSTOMER_DECISION_NOTICE` | log | CustomerNoticeService | Aviso al cliente encolado o motivo de no avisar |
| `HANDOFF_NOTIFY_QUEUED` | log | HandoffNoticeService | Aviso de traspaso encolado al propietario: `conversationId`, `handoff` (motivo), `messageId`, `mode` (`TEXT` o `TEMPLATE`) |
| `HANDOFF_NOTIFY_SKIPPED` | warn | HandoffNoticeService | Traspaso sin aviso: `conversationId`, `handoff` y `reason` (`OWNER_NOT_CONFIGURED`, `OWNER_NUMBER_INVALID`, `OWNER_CONVERSATION`, `WHATSAPP_DISABLED`, `DAILY_LIMIT`, `OWNER_UNREACHABLE`, `NOT_QUEUED`, `NO_CONVERSATION`, `ERROR`) |
| `EMAIL_SENDER_UNVERIFIED` | warn | EmailImportService | Contacto por WhatsApp activado sin `WEB_RESERVATION_HOSTING_ACCOUNT` |
| `EMAIL_AUTH_FAILED` | error | EmailImportService | Credenciales IMAP rechazadas; lectura pausada |
| `EMAIL_IMPORT_DEFERRED` | warn | EmailImportService | Falta la configuración del restaurante; se reintenta |
| `EMAIL_IMPORT_UNAVAILABLE` | warn | EmailImportService | Falló una lectura (`errorName`) |
| `EMAIL_UIDVALIDITY_CHANGED` | warn | EmailImportService | El buzón cambió de `UIDVALIDITY` |
| `EMAIL_WEB_RESERVATION` | log | EmailImportService | Resultado de cada aviso: estado, códigos y referencia web |
| `EMAIL_UNSTORABLE` | error | EmailImportService | Correo descartado tras 5 fallos |
| `CONTACT_PHOTOS_MODE` | log | ContactPhotosService | Canales y límites al arrancar |
| `CONTACT_PHOTOS_SYNC` | log | ContactPhotosService | Recuento de consultas y resultados |
| `CONTACT_PHOTO_LOOKUP_FAILED` | warn | ContactPhotosService | Consulta fallida: canal y código |
| `CONTACT_PHOTOS_UNAVAILABLE` | warn | ContactPhotosService | Falló una pasada |

Otros registros sin campo `code`: el JSON de `GlobalExceptionFilter` (sección 3), `Health check
database failed` de `HealthService` y los errores de recuperación de contraseña de
`PasswordResetService`.

## 5. Seguridad

- **Datos personales y secretos.** Ningún log contiene teléfonos, correos, nombres, contenido de
  mensajes, tokens ni textos de error de proveedores. Las respuestas de error de Meta y OpenAI se
  reducen a códigos. Los eventos rechazados se guardan como huella SHA-256 (`fingerprint`), nunca
  el evento.
- **Firma de webhooks.** `parseSignedEvent` calcula HMAC-SHA256 con `META_APP_SECRET` sobre el
  cuerpo sin procesar (`rawBody: true` en `main.ts`), compara con `timingSafeEqual` y analiza esos
  mismos bytes. La verificación del *challenge* también usa comparación en tiempo constante.
- **Validación de entrada.** `ValidationPipe` global con `whitelist` y `forbidNonWhitelisted`:
  cualquier campo no declarado produce 400. Los comandos internos de canal se validan a mano
  (`validateInboundMessage`) aunque provengan de adaptadores propios.
- **Credenciales.** Contraseñas con bcrypt (12 rondas); tokens de renovación y de recuperación
  almacenados como SHA-256; comparación de hashes en tiempo constante. La respuesta de
  `forgot-password` no revela si el correo existe.
- **Autorización** en el backend (`RolesGuard`), con usuario y sesión verificados en cada petición.
- **Contenido no confiable para Samanta.** Las instrucciones del modelo declaran no confiables el
  contexto y los resultados de herramientas. Las notas `CRM:` y los datos de contacto no se envían
  a OpenAI; el texto del formulario web se depura (`formNotes`).
- **Correo.** Solo remitentes autorizados y, opcionalmente, verificación de la cabecera `Received`
  del hosting; nunca se envía la contraseña sin cifrar.
- **Exposición.** En Dokploy solo `/webhooks` y `/media` son públicos; el resto de la API se alcanza
  por la red interna ([despliegue-dokploy.md](../despliegue-dokploy.md)). `/media/catalog/:file`
  sirve únicamente nombres generados por el backend (`<uuid>.jpg|png`), sin listados ni rutas, con
  `X-Content-Type-Options: nosniff`; las subidas se validan por bytes mágicos (solo JPEG o PNG).

## 6. Estilo y análisis estático

- TypeScript con `strictNullChecks`, `noImplicitAny: false` y módulos `nodenext`
  ([tsconfig.json](../../tsconfig.json)).
- Prettier con comillas simples y comas finales ([.prettierrc](../../.prettierrc)).
- ESLint con `recommendedTypeChecked` de typescript-eslint
  ([eslint.config.mjs](../../eslint.config.mjs)); `no-explicit-any` desactivada;
  `no-floating-promises` y `no-unsafe-argument` como advertencia. `npm run lint:check` no admite
  advertencias.
- Los comentarios del código explican el motivo de cada decisión, en inglés en los módulos más
  recientes y en español en los más antiguos. Los mensajes al usuario están en español.
- Los tipos de Prisma se importan de `generated/prisma/client` y `generated/prisma/enums`.

## 7. Incorporación de un módulo

1. Crear `src/<módulo>/` con `<módulo>.module.ts`, servicio, controlador y, si tiene variables,
   una clase `<módulo>.config.ts` que las valide en su constructor solo cuando el módulo esté
   activado (con `envValue`, `envFlag` y `envInteger`).
2. Proteger el controlador con `@UseGuards(AccessTokenGuard, RolesGuard)` y `@Roles(...)`.
3. Colocar los DTO en `src/dto/` o en el propio módulo, con class-validator.
4. Usar `PrismaService` (global) y una de las transacciones de la sección 1 para las escrituras.
5. Si el módulo tiene un temporizador: `setInterval(...).unref()` en `onModuleInit`, campo
   `running` para evitar solapamientos, captura de errores con un código de log y espera de la
   pasada en `onModuleDestroy`.
6. Importar el módulo en [app.module.ts](../../src/app.module.ts).
7. Añadir las variables a [.env.example](../../.env.example) y a [05-configuracion.md](05-configuracion.md);
   si cambia el contrato HTTP, actualizar [docs/frontend-api](../frontend-api/README.md).
8. Añadir pruebas unitarias (`*.spec.ts`) y, si procede, un archivo `test/<módulo>.cases.ts`.

## 8. Incorporación de un canal de mensajería

1. Crear `src/<canal>/` con `<canal>.config.ts` (indicador, credenciales y exigencia de
   `MESSAGING_ENABLED` y `REDIS_URL`), un `<canal>-transport.module.ts` que exporte la
   configuración y el adaptador, y un `<canal>.module.ts` con controlador y servicio de webhook.
2. Implementar en el adaptador `MessagingChannelAdapter` (entrada: traducir eventos autenticados a
   `InboundMessageCommand`) y `ChannelTransport` (salida: `channel`, `errorPrefix`, `label`,
   `maxTextLength`, `windowClosedMessage`, `enabled`, `providerAccountId`, `assertEnabled`,
   `recipientOf`, `sendMessage` y, si existen plantillas, `sendTemplate`). Ver
   [channel-transport.ts](../../src/messaging/channel-transport.ts).
3. En el envío, lanzar `ChannelSendError('retry')` solo ante un límite explícito del proveedor;
   `unknown` ante tiempo agotado o 5xx; `failed` ante un rechazo definitivo.
4. Registrar el adaptador en el proveedor `CHANNEL_TRANSPORTS` de
   [messaging.module.ts](../../src/messaging/messaging.module.ts) (único punto donde se enumeran los
   canales) e importar su módulo de transporte allí.
5. En el servicio de webhook, reutilizar `verifyChallenge`, `parseSignedEvent`,
   `MessagesService.ingestFromProvider`, `MessageStatusService.accept` y `MessagesService.quarantine`.
6. Si el canal requiere un valor nuevo de `ContactChannel`, añadirlo con una migración y revisar
   `SAMANTA_AUTO_CHANNELS` (`AUTO_CHANNELS`) y los textos de canal de `owner-approval`.
7. Sustituir su configuración en la suite de integración y añadir `test/<canal>.cases.ts`.
