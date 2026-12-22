# Pruebas

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 06 — Pruebas |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Tipos de prueba](#1-tipos-de-prueba)
2. [Pruebas unitarias](#2-pruebas-unitarias)
3. [Pruebas de integración](#3-pruebas-de-integración)
4. [Organización de los casos de integración](#4-organización-de-los-casos-de-integración)
5. [Simulación de Meta, OpenAI e IMAP](#5-simulación-de-meta-openai-e-imap)
6. [Dependencia de Redis](#6-dependencia-de-redis)
7. [Pruebas intermitentes](#7-pruebas-intermitentes)
8. [Verificaciones estáticas](#8-verificaciones-estáticas)

## 1. Tipos de prueba

*Tabla 1. Tipos de prueba.*

| Tipo | Ubicación | Configuración | Requisitos |
|---|---|---|---|
| Unitarias | `src/**/*.spec.ts` | Sección `jest` de [package.json](../../package.json) (`rootDir: src`, `ts-jest`) | Ninguno: no usan base de datos, Redis ni red |
| Integración | `test/*.e2e-spec.ts` y `test/*.cases.ts` | [test/jest-e2e.json](../../test/jest-e2e.json) (`maxWorkers: 1`) | PostgreSQL con permiso `CREATEDB`; Redis opcional (sección 6) |

## 2. Pruebas unitarias

*Tabla 2. Órdenes de las pruebas unitarias.*

| Orden | Uso |
|---|---|
| `npx jest` o `npm test` | Suite completa |
| `npx jest src/owner-approval` | Un directorio o archivo |
| `npx jest -t "<texto>"` | Pruebas cuyo nombre contiene el texto |
| `npm run test:cov` | Cobertura en `coverage/` |

Resultado de la ejecución del 09/12/2026 sobre el commit `086fd27`: **59 suites y 915 pruebas
aprobadas** en unos 7 s. La salida incluye trazas de error registradas por pruebas que ejercitan
rutas de error; no indican fallos.

Las pruebas unitarias cubren funciones puras y servicios con dependencias simuladas: reglas de
reservas, normalización de contactos, analizadores de webhooks y de correo, clasificación de
errores de Meta y OpenAI, plantillas, validación del entorno, DTO y estadísticas.

## 3. Pruebas de integración

### 3.1 Suites

*Tabla 3. Suites de integración.*

| Archivo | Condición de ejecución | Contenido |
|---|---|---|
| [reservations.integration.e2e-spec.ts](../../test/reservations.integration.e2e-spec.ts) | `RESERVATIONS_INTEGRATION=1` | Solicitudes de reserva, reservas y calendario; registra además todos los archivos `*.cases.ts` (sección 4) |
| [utc-timestamps.integration.e2e-spec.ts](../../test/utc-timestamps.integration.e2e-spec.ts) | `RESERVATIONS_INTEGRATION=1` | Sesiones UTC y reparación de fechas de la migración `20261103000000_utc_timestamps` |
| [customers.integration.e2e-spec.ts](../../test/customers.integration.e2e-spec.ts) | `CUSTOMERS_INTEGRATION=1` | Clientes e identidad de WhatsApp (base `crm_customers_test_*`) |
| [app.e2e-spec.ts](../../test/app.e2e-spec.ts) | Siempre | `GET /` y `GET /health` |

**Advertencia sobre `app.e2e-spec.ts`:** no tiene condición de activación y arranca el `AppModule`
completo con la configuración del `.env` del directorio de trabajo, incluida la base de datos de
`DATABASE_URL` y los temporizadores activados en ese archivo. Antes de ejecutar `npm run test:e2e`
debe comprobarse que el `.env` no apunta a la base de producción ni activa servicios con efectos
externos, o bien limitar la ejecución a las suites de integración pasando un patrón de ruta como
argumento posicional (`npm run test:e2e -- --runInBand integration`).

### 3.2 Ejecución

PowerShell, desde la raíz del repositorio:

```powershell
$env:RESERVATIONS_INTEGRATION = '1'
npm run test:e2e -- --runInBand
Remove-Item Env:RESERVATIONS_INTEGRATION
```

Bash, desde otro directorio de trabajo (por ejemplo, un *worktree*) con el `.env` del repositorio
principal:

```bash
RESERVATIONS_INTEGRATION=1 DOTENV_CONFIG_PATH=/ruta/a/bk-crm/.env \
  node -r dotenv/config --experimental-vm-modules node_modules/jest/bin/jest.js \
  --config ./test/jest-e2e.json -t "Samanta"
```

`DOTENV_CONFIG_PATH` lo interpreta `dotenv/config`, que la suite importa en su primera línea. Para
incluir la suite de clientes se añade `CUSTOMERS_INTEGRATION=1`. Las guías
[reservations-postman.md](../reservations-postman.md) y
[quality-2026-10-30.md](../quality-2026-10-30.md) contienen ejemplos adicionales.

### 3.3 Base de datos temporal

En `beforeAll`, la suite principal:

1. Conecta a `TEST_DATABASE_URL` (o, en su defecto, a `DATABASE_URL`) y crea una base
   `crm_reservations_test_<32 hexadecimales>`. El nombre se valida con una expresión regular antes
   de crearla y antes de eliminarla.
2. Aplica cada `prisma/migrations/*/migration.sql` en orden alfabético con el cliente `pg`, sin la
   CLI de Prisma.
3. Crea un `PrismaClient` con `createPgAdapter` y compila el `AppModule` sustituyendo
   `PrismaService` y los proveedores de la sección 5.
4. Asigna un `MESSAGING_QUEUE_PREFIX` aleatorio (`crm-test-<uuid>`) para no compartir colas con un
   backend en ejecución.
5. Inserta la configuración del restaurante, un usuario por rol (con inicio de sesión real para
   obtener los tokens), un cliente, una categoría y tres elementos (activo, inactivo y borrador).

En `afterAll` cierra la aplicación y elimina la base temporal. La base indicada en `DATABASE_URL`
no se modifica; solo se usa como punto de conexión para crear y eliminar la temporal.

Proveedores **no** sustituidos que leen el `.env`: `OwnerApprovalConfig`, `ContactPhotosConfig`,
`ConfigService` (JWT, `MESSAGING_ENABLED`, `REDIS_URL`) y los temporizadores asociados.

## 4. Organización de los casos de integración

Cada archivo `test/<área>.cases.ts` exporta una función `register<Área>Tests(contexto)` que declara
sus `describe`. La suite principal las invoca al final, con un contexto de funciones de acceso
(`server()`, `app()`, `prisma()`, `auth(rol)`), de modo que todas comparten la misma base temporal y
la misma aplicación.

*Tabla 4. Archivos de casos de integración.*

| Archivo | Área |
|---|---|
| [sprint2-closure.cases.ts](../../test/sprint2-closure.cases.ts) | Matriz HTTP de permisos y catálogo |
| [messaging-core.cases.ts](../../test/messaging-core.cases.ts) | Ingestión, outbox, leases, reintentos y restricciones SQL |
| [whatsapp.cases.ts](../../test/whatsapp.cases.ts) | Webhook firmado, envío, plantillas y recuperación tras fallos |
| [messenger.cases.ts](../../test/messenger.cases.ts) | Webhook, envío y *watermark* |
| [instagram.cases.ts](../../test/instagram.cases.ts) | Webhook y envío |
| [samanta.cases.ts](../../test/samanta.cases.ts) | Borradores manuales, modo automático y solicitudes registradas por Samanta (M8.2) |
| [samanta-menu.cases.ts](../../test/samanta-menu.cases.ts) | Herramientas de la carta contra PostgreSQL |
| [email.cases.ts](../../test/email.cases.ts) | Importación de reservas de la web |
| [owner-approval.cases.ts](../../test/owner-approval.cases.ts) | M9.1, M9.2, modo de texto temporal y aviso al cliente |
| [contact-photos.cases.ts](../../test/contact-photos.cases.ts) | Fotos de perfil |
| [catalog-photos.cases.ts](../../test/catalog-photos.cases.ts) | Fotos del catálogo: subida, borrado, principal, servido público, mensajes `IMAGE` por la cola y fotos en los borradores de Samanta (`MEDIA_DIR` temporal; Meta simulado con `fetch`) |
| [handoff-notice.cases.ts](../../test/handoff-notice.cases.ts) | Aviso al propietario cuando Samanta pasa una conversación a una persona: plantilla con botón URL, texto libre con la ventana abierta, una vez por pausa, sin número del dueño, interruptor apagado y tope diario (adaptador de WhatsApp espiado) |
| [isolated-redis.ts](../../test/isolated-redis.ts) | Utilidades: `eventually` y `IsolatedRedis` (contenedor Docker propio) |

Para añadir un área nueva: crear `test/<área>.cases.ts` con su función `register…Tests`, importarla
en `reservations.integration.e2e-spec.ts` e invocarla junto a las demás.

## 5. Simulación de Meta, OpenAI e IMAP

Ninguna prueba se conecta a Meta, OpenAI, el servidor IMAP ni Resend.

*Tabla 5. Sustituciones en las pruebas.*

| Dependencia externa | Técnica |
|---|---|
| Configuración de Meta | `whatsappTestConfig`, `messengerTestConfig`, `instagramTestConfig`: instancias reales de las clases `*Config` con valores ficticios (`META_APP_SECRET = 'fake-secret'`) |
| Webhooks de Meta | Peticiones HTTP reales firmadas con `createHmac('sha256', appSecret)` |
| Envío a Meta (integración) | `jest.spyOn(adapter, 'sendMessage')` devuelve un `wamid` ficticio o simula errores |
| Envío a Meta (unitarias) | Sustitución de `fetch` global en `whatsapp.spec.ts`, `whatsapp-templates.spec.ts`, `messenger.spec.ts`, `instagram.spec.ts` y `contact-photos.cases.ts` |
| OpenAI (integración) | `SamantaProvider` sustituido por `samantaTestProvider` (`generate` es un `jest.fn`) y `SamantaConfig` por `samantaTestConfig` |
| OpenAI (unitarias) | `samanta.provider.spec.ts` y `samanta.provider-tools.spec.ts` sustituyen `fetch` |
| IMAP | `MailboxReader` sustituido por `emailTestReader` (buzón en memoria) y `EmailConfig` por `emailTestConfig` |
| Resend | `MailService` sustituido por `closureMail` |

## 6. Dependencia de Redis

- Las pruebas unitarias no requieren Redis.
- En integración, si el `.env` tiene `MESSAGING_ENABLED=true`, la aplicación de prueba arranca el
  dispatcher y los workers contra el `REDIS_URL` del `.env`, con el prefijo aleatorio de la
  sección 3.3. Sin Redis disponible se registran `MESSAGING_REDIS_UNAVAILABLE`; el efecto sobre los
  casos que dependen del procesamiento en segundo plano no se ha verificado en esta revisión.
- Las pruebas de colas reales están condicionadas a `MESSAGING_REDIS_INTEGRATION=1` y
  `TEST_REDIS_URL`; la de caída y reinicio del broker, a `MESSAGING_REDIS_RESTART_INTEGRATION=1`
  y Docker (`TEST_DOCKER_BIN`). Esta última crea un contenedor con nombre aleatorio y etiqueta
  propia, y se niega a operar sobre contenedores ajenos.
- Redis local para desarrollo: [compose.yaml](../../compose.yaml) y [redis-docker.md](../redis-docker.md).

## 7. Pruebas intermitentes

Durante el desarrollo se observaron fallos esporádicos (entre dos y cuatro por ejecución completa)
en casos de mensajería, Samanta, WhatsApp, Instagram y M9.1, también sobre la rama principal sin
cambios. Las causas identificadas son:

- **Concurrencia con los procesos en segundo plano.** Con `MESSAGING_ENABLED=true` en el `.env`, el
  dispatcher, los workers y los temporizadores de Samanta y del propietario se ejecutan durante la
  prueba y compiten con los casos que invocan `process()` o `runOnce()` directamente.
- **Conflictos de serialización (P2034).** Las pruebas de concurrencia provocan conflictos que
  `MessagingTransactionService` reintenta un número limitado de veces; bajo carga pueden agotarse.

Estas observaciones proceden del historial de desarrollo y no se han reproducido en esta revisión.
Procedimiento recomendado ante un fallo: repetir el caso aislado con `-t "<nombre>"` y compararlo
con una ejecución de referencia sobre la rama principal antes de atribuirlo a un cambio.

## 8. Verificaciones estáticas

*Tabla 6. Verificaciones estáticas.*

| Orden | Uso |
|---|---|
| `npx tsc --noEmit -p tsconfig.build.json` | Comprobación de tipos del código de producción (excluye pruebas) |
| `npm run lint:check` | ESLint sin modificar archivos, con `--max-warnings=0` |
| `npm run lint` | ESLint con corrección automática (`--fix`) |
| `npm run format` | Prettier sobre `src` y `test` |

La comprobación de tipos requiere el cliente Prisma generado (`npx prisma generate`; no se conecta a
ninguna base).
