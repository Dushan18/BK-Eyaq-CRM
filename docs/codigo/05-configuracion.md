# Configuración por variables de entorno

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 05 — Configuración por variables de entorno |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Lectura de las variables](#1-lectura-de-las-variables)
2. [Validación en producción](#2-validación-en-producción)
3. [Variables por módulo](#3-variables-por-módulo)
4. [Variables de pruebas y utilidades](#4-variables-de-pruebas-y-utilidades)
5. [Diferencias entre `.env.example` y los valores por defecto](#5-diferencias-entre-envexample-y-los-valores-por-defecto)

## 1. Lectura de las variables

### 1.1 Origen

`ConfigModule.forRoot({ envFilePath: '.env' })` carga el archivo `.env` del directorio de trabajo
si existe; las variables del proceso tienen prioridad. En la imagen Docker no existe `.env`: la
configuración se define en Dokploy (*Environment*). La plantilla de producción es
[.env.example](../../.env.example); la guía de despliegue,
[despliegue-dokploy.md](../despliegue-dokploy.md).

Las fuentes de verdad de este documento son las clases `*Config`
([whatsapp.config.ts](../../src/whatsapp/whatsapp.config.ts),
[messenger.config.ts](../../src/messenger/messenger.config.ts),
[instagram.config.ts](../../src/instagram/instagram.config.ts),
[samanta.config.ts](../../src/samanta/samanta.config.ts),
[email.config.ts](../../src/email/email.config.ts),
[owner-approval.config.ts](../../src/owner-approval/owner-approval.config.ts),
[contact-photos.config.ts](../../src/contact-photos/contact-photos.config.ts),
[media.config.ts](../../src/media/media.config.ts)),
[production-env.ts](../../src/config/production-env.ts) y las lecturas directas de
`ConfigService` en `auth`, `database` y `messaging`.

### 1.2 Reglas de interpretación

*Tabla 1. Reglas de interpretación de las variables.*

| Regla | Ámbito |
|---|---|
| Un valor vacío (`CLAVE=`) equivale a no definido y se aplica el valor por defecto | Samanta, correo, aprobación del propietario, fotos de perfil, fotos del catálogo (`envValue`, [env-values.ts](../../src/common/env-values.ts)) |
| Un valor vacío es inválido y detiene el arranque | `MESSAGING_ENABLED`, `WHATSAPP_ENABLED`, `MESSENGER_ENABLED`, `INSTAGRAM_ENABLED` (se leen con `?? 'false'` y solo admiten `true` o `false`) |
| Los indicadores solo admiten `true` o `false`; cualquier otro valor detiene el arranque | Todas las variables booleanas |
| Los enteros fuera de rango detienen el arranque con el mensaje `<CLAVE> fuera de rango` | `envInteger` y equivalentes |
| Las variables de un módulo opcional solo se validan con el módulo activado | WhatsApp, Messenger, Instagram, Samanta, correo, aprobación del propietario, fotos de perfil |

Un error de configuración impide crear la aplicación; el mensaje identifica la variable afectada.

## 2. Validación en producción

Con `NODE_ENV=production` (fijado por el [Dockerfile](../../Dockerfile)), `main.ts` ejecuta
`assertProductionEnv` antes de crear la aplicación y enumera todos los problemas detectados en un
único error.

![Figura 1. Validación del entorno de producción](img/codigo/validacion-produccion.png)

*Figura 1. Validación del entorno de producción — fuente: [src/config/production-env.ts](../../src/config/production-env.ts) (líneas 11–58)*

*Tabla 2. Comprobaciones exclusivas de producción.*

| Variable | Condición exigida |
|---|---|
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Al menos 32 caracteres y sin el prefijo `reemplazar` |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | Valores distintos entre sí |
| `FRONTEND_RESET_PASSWORD_URL` | URL `https` cuyo host no sea `localhost`, `127.0.0.1` ni `[::1]` |
| `RESEND_FROM_EMAIL` | Definida y con un dominio distinto de `resend.dev` |
| `MEDIA_PUBLIC_BASE_URL` | Opcional; si está definida, URL `https` sin parámetros cuyo host no sea `localhost`, `127.0.0.1` ni `[::1]` (Meta descarga de ahí las fotos del catálogo) |
| `HANDOFF_NOTIFY_PANEL_URL` | Solo con `HANDOFF_NOTIFY_ENABLED=true` y si está definida: URL `https` sin parámetros cuyo host no sea local (el propietario abre de ahí la conversación) |

Fuera de producción no se aplica ninguna de estas comprobaciones.

## 3. Variables por módulo

### 3.1 Servidor y arranque

*Tabla 3. Servidor y arranque.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `NODE_ENV` | `production` en la imagen | — | Activa la validación de la sección 2 |
| `PORT` | `3000` | — | Puerto HTTP |
| `TRUST_PROXY` | Sin definir | Número (saltos) o lista de direcciones | Configura `trust proxy` de Express; necesario detrás de Traefik para que el limitador de intentos use la IP real |
| `RUN_MIGRATIONS` | `true` | `true` para ejecutar | `entrypoint.sh` ejecuta `prisma migrate deploy` antes de arrancar |

### 3.2 Base de datos, Redis y mensajería

*Tabla 4. Base de datos, Redis y mensajería.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `DATABASE_URL` | — | Obligatoria | Conexión PostgreSQL; se le añade `-c TimeZone=UTC` en `options` |
| `MESSAGING_ENABLED` | `false` | `true`/`false`; vacío es inválido | Arranca el dispatcher del outbox y los workers BullMQ. Requerida por WhatsApp, Messenger, Instagram, Samanta automática y el envío al propietario |
| `REDIS_URL` | — | Obligatoria con mensajería; `redis://` o `rediss://`, base numérica, sin parámetros de consulta | Conexión de BullMQ (`rediss` activa TLS) |
| `MESSAGING_QUEUE_PREFIX` | `eyaq-messaging` | `[a-zA-Z0-9_-]{1,80}` | Prefijo de las colas; debe diferir entre entornos que compartan Redis |

### 3.3 Autenticación

*Tabla 5. Autenticación.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `JWT_SECRET` | — | Obligatoria al arrancar; en producción, sección 2 | Firma del token de acceso |
| `JWT_EXPIRES_IN` | — | Obligatoria al arrancar (formato de `ms`, p. ej. `15m`) | Vigencia del token de acceso |
| `JWT_REFRESH_SECRET` | — | Se comprueba al iniciar sesión (error 500 si falta); en producción, sección 2 | Firma del token de renovación |
| `JWT_REFRESH_EXPIRES_IN` | — | Se comprueba al iniciar sesión | Vigencia del token de renovación. La sesión en base de datos caduca a los 7 días con independencia de este valor |
| `PASSWORD_RESET_TOKEN_TTL_MINUTES` | `15` | Entero 1–1440, validado al arrancar | Vigencia del enlace de recuperación |
| `FRONTEND_RESET_PASSWORD_URL` | `http://localhost:5173/reset-password` | URL `http`/`https`; en producción, sección 2 | Base del enlace enviado por correo (`?token=`) |

### 3.4 Correo de recuperación (Resend)

*Tabla 6. Correo de recuperación.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `RESEND_API_KEY` | — | Obligatoria siempre: sin ella la aplicación no arranca | Credencial de Resend |
| `RESEND_FROM_EMAIL` | `EYAQ Systems <onboarding@resend.dev>` | En producción, sección 2 | Remitente. `resend.dev` solo entrega al titular de la cuenta de Resend |

### 3.5 WhatsApp Cloud API

*Tabla 7. WhatsApp.*

| Variable | Por defecto | Validación (con el canal activado) | Efecto |
|---|---|---|---|
| `WHATSAPP_ENABLED` | `false` | `true`/`false`; vacío es inválido | Activa webhook y transporte. Requiere `MESSAGING_ENABLED=true` y `REDIS_URL` |
| `WHATSAPP_ACCESS_TOKEN` | — | Obligatoria | Token Bearer de la Graph API |
| `WHATSAPP_VERIFY_TOKEN` | — | Obligatoria | Verificación `hub.verify_token` |
| `WHATSAPP_PHONE_NUMBER_ID` | — | Obligatoria, solo dígitos | Número emisor; filtra los webhooks |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | — | Obligatoria, solo dígitos | Cuenta de empresa; filtra los webhooks |
| `WHATSAPP_API_VERSION` | — | Obligatoria, formato `vN.N` | Versión de la Graph API |
| `META_APP_SECRET` | — | Obligatoria (compartida por los tres canales) | Firma `X-Hub-Signature-256` |

### 3.6 Messenger

*Tabla 8. Messenger.*

| Variable | Por defecto | Validación (con el canal activado) | Efecto |
|---|---|---|---|
| `MESSENGER_ENABLED` | `false` | `true`/`false`; vacío es inválido | Requiere `MESSAGING_ENABLED=true` y `REDIS_URL` |
| `MESSENGER_PAGE_ID` | — | Obligatoria, solo dígitos | Página; filtra los webhooks |
| `MESSENGER_PAGE_ACCESS_TOKEN` | — | Obligatoria | Envío, nombre del remitente y fotos de perfil |
| `MESSENGER_VERIFY_TOKEN` | — | Obligatoria | Verificación del webhook |
| `MESSENGER_API_VERSION` | — | Obligatoria, `vN.N` | Versión de la Graph API |

### 3.7 Instagram

*Tabla 9. Instagram.*

| Variable | Por defecto | Validación (con el canal activado) | Efecto |
|---|---|---|---|
| `INSTAGRAM_ENABLED` | `false` | `true`/`false`; vacío es inválido | Requiere `MESSAGING_ENABLED=true` y `REDIS_URL` |
| `INSTAGRAM_ACCOUNT_ID` | — | Obligatoria, solo dígitos | Cuenta; filtra los webhooks |
| `INSTAGRAM_VERIFY_TOKEN` | — | Obligatoria | Verificación del webhook |
| `INSTAGRAM_ACCESS_TOKEN` | — | Opcional | Sin token el canal solo recibe; con token responde y consulta nombre y foto |
| `INSTAGRAM_API_VERSION` | — | `vN.N`, solo se valida si hay token | Versión de la Graph API |

### 3.8 Samanta

Las variables numéricas y la lista de canales solo se validan con `SAMANTA_ENABLED=true`.

*Tabla 10. Samanta.*

| Variable | Por defecto | Rango | Efecto |
|---|---|---|---|
| `SAMANTA_ENABLED` | `false` | `true`/`false` | Activa el módulo; exige `OPENAI_API_KEY` |
| `OPENAI_API_KEY` | — | Obligatoria con el módulo activado | Credencial de OpenAI |
| `SAMANTA_MODEL` | `gpt-6-luna` | `[a-zA-Z0-9._-]{1,80}` | Modelo de OpenAI |
| `SAMANTA_DAILY_LIMIT` | `100` | 1–10000 | Generaciones por día UTC (ambos modos) |
| `SAMANTA_CONCURRENT_LIMIT` | `2` | 1–10 | Generaciones simultáneas |
| `SAMANTA_TIMEOUT_MS` | `20000` | 1000–60000 | Tiempo total de una respuesta, rondas de herramientas incluidas |
| `SAMANTA_MAX_OUTPUT_TOKENS` | `4096` | 256–16384 | `max_output_tokens` |
| `SAMANTA_REASONING_EFFORT` | `low` | `minimal`, `low`, `medium` | Esfuerzo de razonamiento |
| `SAMANTA_MENU_TOOLS` | `true` | `true`/`false` | Herramientas de consulta de la carta; `false` incluye los primeros elementos en el contexto |
| `SAMANTA_MAX_TOOL_ROUNDS` | `3` | 1–5 | Rondas de herramientas; cada ronda es una llamada facturable |
| `SAMANTA_AUTO_ENABLED` | `false` | `true`/`false` | Modo automático; exige `SAMANTA_ENABLED=true` y, para arrancar, `MESSAGING_ENABLED=true` |
| `SAMANTA_AUTO_SEND` | `false` | `true`/`false` | `false` = modo sombra (borradores `READY`, sin envío ni solicitudes de reserva) |
| `SAMANTA_AUTO_CHANNELS` | `WHATSAPP,FACEBOOK,INSTAGRAM` | Subconjunto de esos valores | Canales con respuesta automática |
| `SAMANTA_AUTO_DELAY_MS` | `8000` | 0–60000 | Espera para agrupar mensajes consecutivos |
| `SAMANTA_AUTO_POLL_MS` | `250` | 100–5000 | Frecuencia de búsqueda de respuestas vencidas |
| `SAMANTA_AUTO_MAX_PER_HOUR` | `12` | 1–100 | Respuestas automáticas por conversación y hora |

La vigencia de un borrador (15 min, `draftTtlMs`) no es configurable.

### 3.9 Correo: reservas de la web por IMAP

Con `EMAIL_ENABLED=false` no se lee ni se valida ninguna otra variable de este grupo: se usan los
valores por defecto.

*Tabla 11. Correo y reservas de la web.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `EMAIL_ENABLED` | `false` | `true`/`false` | Activa la lectura del buzón |
| `EMAIL_IMAP_HOST` | — | Obligatoria | Servidor IMAP |
| `EMAIL_IMAP_PORT` | `993` | 1–65535 | Puerto |
| `EMAIL_IMAP_SECURE` | `true` | `true`/`false` | TLS implícito; con `false` se exige STARTTLS |
| `EMAIL_USER`, `EMAIL_PASSWORD` | — | Obligatorias | Credenciales; el usuario se guarda en minúsculas |
| `EMAIL_MAILBOX` | `INBOX` | — | Carpeta leída |
| `EMAIL_POLL_SECONDS` | `60` | 15–3600 | Intervalo de lectura |
| `EMAIL_IMPORT_SINCE_DAYS` | `30` | 1–365 | Antigüedad máxima en la primera lectura |
| `WEB_RESERVATION_SENDERS` | — | Obligatoria; lista de correos válidos | Remitentes admitidos |
| `WEB_RESERVATION_HOSTING_ACCOUNT` | Sin definir | `[a-z0-9_.-]{1,32}` | Exige el envío local desde esa cuenta del hosting (cabecera `Received`) |
| `WEB_RESERVATION_WHATSAPP` | `false` | `true`/`false` | Contacta al cliente por WhatsApp |
| `WEB_RESERVATION_CONTACT_MAX_HOURS` | `24` | 1–168 | Antigüedad máxima del aviso para contactar |
| `WEB_RESERVATION_TEMPLATE` | `solicitud_reserva_web` | `[a-z0-9_]{1,512}` | Plantilla con la ventana cerrada |
| `WEB_RESERVATION_TEMPLATE_LANGUAGES` | `es` | Códigos como `es` o `en_US` | Idiomas de la plantilla |
| `WEB_RESERVATION_DAILY_LIMIT` | `50` | 1–1000 | Plantillas por día UTC (cuenta todas las plantillas del sistema) |

### 3.10 Aprobación del propietario y aviso al cliente

`OWNER_APPROVAL_TEXT_FALLBACK_ENABLED` y `CUSTOMER_DECISION_TEMPLATES_ENABLED` se validan aunque el
envío al propietario esté desactivado. Además se requieren `ownerWhatsappNumber` y
`approvalResponsibleId` en la configuración del restaurante.

*Tabla 12. Aprobación del propietario (M9).*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `OWNER_APPROVAL_ENABLED` | `false` | `true`/`false` | Activa M9.1; requiere `MESSAGING_ENABLED=true` |
| `OWNER_APPROVAL_TEMPLATE` | `aprobacion_reserva_propietario` | `[a-z0-9_]{1,512}` | Plantilla al propietario |
| `OWNER_APPROVAL_TEMPLATE_LANGUAGE` | `es` | `es`, `es_PE`, etc. | Idioma de la plantilla |
| `OWNER_APPROVAL_MAX_AGE_HOURS` | `24` | 1–168 | Antigüedad máxima de una solicitud de reserva para enviarse |
| `OWNER_APPROVAL_POLL_SECONDS` | `15` | 5–300 | Intervalo del servicio |
| `OWNER_APPROVAL_TEXT_FALLBACK_ENABLED` | `false` | `true`/`false` | Temporal: texto en lugar de plantilla, solo con la ventana del propietario abierta |
| `CUSTOMER_DECISION_TEMPLATES_ENABLED` | `false` | `true`/`false` | Plantillas de aviso al cliente con la ventana cerrada (M9.3) |
| `CUSTOMER_DECISION_TEMPLATE_ACCEPTED` | `reserva_aprobada` | `[a-z0-9_]` si están activadas | Plantilla de aceptación |
| `CUSTOMER_DECISION_TEMPLATE_REJECTED` | `reserva_no_aprobada` | Ídem | Plantilla de rechazo |
| `CUSTOMER_DECISION_TEMPLATE_CHANGE` | `reserva_cambio_propuesto` | Ídem | Plantilla de cambio propuesto |
| `CUSTOMER_DECISION_TEMPLATE_LANGUAGE` | `es` | `es`, `es_PE`, etc. | Idioma de las plantillas de aviso |
| `HANDOFF_NOTIFY_ENABLED` | `false` | `true`/`false` | Aviso al propietario cuando Samanta pasa una conversación a una persona ([04-flujos.md](04-flujos.md), sección 2.3) |
| `HANDOFF_NOTIFY_TEMPLATE` | `aviso_atencion_personal` | `[a-z0-9_]{1,512}` si está activado | Plantilla del aviso (ventana del propietario cerrada) |
| `HANDOFF_NOTIFY_TEMPLATE_LANGUAGE` | `es` | `es`, `es_PE`, etc., si está activado | Idioma de la plantilla del aviso |
| `HANDOFF_NOTIFY_DAILY_LIMIT` | `30` | 1–1000 si está activado | Avisos por día UTC como máximo |
| `HANDOFF_NOTIFY_PANEL_URL` | `https://panel.perucheck.cloud` | URL `http`/`https` sin parámetros ni credenciales, si está activado; en producción, sección 2 | Enlace del texto libre (`<url>/bandeja?c=<conversationId>`). La plantilla usa la URL de su botón, fijada en Meta |

El aviso de traspaso solo necesita `ownerWhatsappNumber` (no `approvalResponsibleId` ni
`OWNER_APPROVAL_ENABLED`) y WhatsApp habilitado; sus variables solo se validan con
`HANDOFF_NOTIFY_ENABLED=true`.

### 3.11 Fotos de perfil

*Tabla 13. Fotos de perfil.*

| Variable | Por defecto | Validación (con el módulo activado) | Efecto |
|---|---|---|---|
| `CONTACT_PHOTOS_ENABLED` | `false` | `true`/`false` | Activa el temporizador (cada 5 s) |
| `CONTACT_PHOTOS_CHANNELS` | `INSTAGRAM` | `INSTAGRAM`, `FACEBOOK` | Canales consultados; requieren el canal activado y su token |
| `CONTACT_PHOTOS_ACTIVE_DAYS` | `30` | 1–365 | Solo clientes que escribieron en ese periodo |
| `CONTACT_PHOTOS_PER_MINUTE` | `20` | 1–120 | Consultas a Meta por minuto |

### 3.12 Fotos del catálogo (media)

*Tabla 14. Fotos del catálogo.*

| Variable | Por defecto | Validación | Efecto |
|---|---|---|---|
| `MEDIA_DIR` | `./uploads` (relativa al directorio de trabajo); `/app/uploads` en la imagen Docker | Ruta | Carpeta de los archivos subidos; las fotos van a `MEDIA_DIR/catalog/<uuid>.jpg\|png`. En producción debe ser un volumen persistente |
| `MEDIA_PUBLIC_BASE_URL` | `http://localhost:3000/media` | URL `http`/`https` sin parámetros ni credenciales (al arrancar); en producción, sección 2 | Base de las URLs guardadas en `commercial_item_images.url` (`<base>/catalog/<archivo>`) y servidas por `GET /media/catalog/:file`. Meta descarga de aquí las fotos que envía Samanta |

### 3.13 Seed

*Tabla 15. Variables del seed.*

| Variable | Por defecto | Efecto |
|---|---|---|
| `ADMIN_EMAIL` | `admin@eyaqsystems.com` (solo si no está definida) | Correo del administrador inicial |
| `ADMIN_PASSWORD` | `ChangeMe123!` (solo si no está definida) | Contraseña inicial; no se modifica si el usuario ya existe |

Una variable definida con valor vacío no activa el valor por defecto
([03-modelo-de-datos.md](03-modelo-de-datos.md), sección 6.2).

## 4. Variables de pruebas y utilidades

*Tabla 16. Variables de pruebas y utilidades.*

| Variable | Uso |
|---|---|
| `RESERVATIONS_INTEGRATION=1` | Habilita las suites de integración principales ([06-pruebas.md](06-pruebas.md)) |
| `CUSTOMERS_INTEGRATION=1` | Habilita `test/customers.integration.e2e-spec.ts` |
| `TEST_DATABASE_URL` | Servidor PostgreSQL para crear las bases temporales; si falta, se usa `DATABASE_URL` |
| `DOTENV_CONFIG_PATH` | Ruta del `.env` que carga `dotenv/config` (útil al ejecutar desde otro directorio) |
| `MESSAGING_REDIS_INTEGRATION=1`, `TEST_REDIS_URL` | Pruebas con Redis real y prefijo aislado |
| `MESSAGING_REDIS_RESTART_INTEGRATION=1`, `TEST_DOCKER_BIN` | Prueba de caída y reinicio de un Redis en un contenedor Docker propio |
| `ALLOW_MESSAGING_DEMO=true` | Habilita `scripts/seed-messaging-demo.ts` (no en producción, PostgreSQL local) |

## 5. Diferencias entre `.env.example` y los valores por defecto

`.env.example` es una plantilla de producción y activa funciones que en el código están
desactivadas por defecto. Una variable omitida en el entorno toma el valor del código, no el de la
plantilla.

*Tabla 17. Valores que difieren entre la plantilla y el código.*

| Variable | Código | `.env.example` |
|---|---|---|
| `MESSAGING_ENABLED`, `WHATSAPP_ENABLED`, `MESSENGER_ENABLED`, `INSTAGRAM_ENABLED` | `false` | `true` |
| `SAMANTA_ENABLED`, `SAMANTA_AUTO_ENABLED` | `false` | `true` |
| `EMAIL_ENABLED`, `OWNER_APPROVAL_ENABLED` | `false` | `true` |
| `OWNER_APPROVAL_TEXT_FALLBACK_ENABLED` | `false` | `true` (temporal) |
| `SAMANTA_DAILY_LIMIT` | `100` | `300` |
| `SAMANTA_CONCURRENT_LIMIT` | `2` | `1` |
| `SAMANTA_TIMEOUT_MS` | `20000` | `45000` |
| `SAMANTA_AUTO_DELAY_MS` | `8000` | `2000` |
| `WHATSAPP_API_VERSION`, `MESSENGER_API_VERSION`, `INSTAGRAM_API_VERSION` | Sin valor (obligatorias) | `v26.0` |
| `WEB_RESERVATION_SENDERS` | Sin valor (obligatoria) | `reservas@sabormagicorestaurant.com` |
| `MEDIA_DIR` | `./uploads` (la imagen fija `/app/uploads`) | `/app/uploads` |
| `MEDIA_PUBLIC_BASE_URL` | `http://localhost:3000/media` | `https://api.perucheck.cloud/media` |
