# CRM Inteligente EYAQ Systems — Backend (bk-crm)

API y procesos de servidor del CRM Inteligente de **EYAQ Systems** para el restaurante **Sabor Mágico Grill**.
Centraliza las conversaciones de WhatsApp, Messenger e Instagram y las reservas de la página web, y conecta
a **Samanta**, la asistente con IA, con el flujo de aprobación del propietario por WhatsApp.

El panel web es el proyecto **ft-crm** (Next.js), que consume esta API a través de su BFF.

## Contenido

1. [Qué hace](#1-qué-hace)
2. [Tecnologías](#2-tecnologías)
3. [Requisitos](#3-requisitos)
4. [Puesta en marcha local](#4-puesta-en-marcha-local)
5. [Configuración](#5-configuración)
6. [API](#6-api)
7. [Pruebas](#7-pruebas)
8. [Despliegue](#8-despliegue)
9. [Documentación](#9-documentación)
10. [Estado del proyecto](#10-estado-del-proyecto)
11. [Seguridad](#11-seguridad)
12. [Licencia](#12-licencia)

## 1. Qué hace

**Flujo principal:**

1. Un cliente escribe por WhatsApp, Messenger o Instagram, o reserva en la página web. La reserva web
   llega por correo y se importa por IMAP.
2. Samanta conversa con el cliente, consulta la carta y, con los datos confirmados, registra una
   **solicitud de reserva** (`RES-AAAA-NNNNNN`).
3. La solicitud se envía al **WhatsApp personal del propietario**: una plantilla con los botones
   Aceptar, Rechazar y Proponer cambio.
4. Si el propietario acepta, se crea la **reserva**, que entra al calendario, y se avisa al cliente.

Samanta nunca confirma una reserva por su cuenta.

| Área | Módulos (`src/`) | Funciones |
|---|---|---|
| Acceso | `auth`, `users`, `roles`, `strategies` | Inicio de sesión con JWT y refresh rotativo, sesiones en PostgreSQL, recuperación de contraseña por correo (Resend), usuarios y roles `ADMIN`, `OWNER`, `OPERATOR`, `SUPPORT` |
| Negocio | `restaurant-config`, `commercial`, `customers` | Configuración del restaurante (horarios, políticas, propietario), catálogo comercial con aprobación, clientes e intereses |
| Mensajería | `messaging`, `whatsapp`, `messenger`, `instagram` | Webhooks de Meta firmados, Bandeja unificada, colas con BullMQ, outbox transaccional, idempotencia y estados de entrega |
| Reservas web | `email` | Importación de las reservas del formulario web desde el buzón IMAP del restaurante |
| Asistente | `samanta` | Borradores con revisión humana (modo sombra) y respuesta automática, con consulta de la carta mediante herramientas de solo lectura |
| Reservas | `reservation-requests`, `reservations` | Solicitudes con historial de estados y reservas del calendario |
| Propietario | `owner-approval` | Envío de solicitudes al propietario por WhatsApp, lectura de su respuesta y aviso al cliente |
| Complementos | `contact-photos`, `statistics`, `health` | Fotos de perfil de Instagram y Messenger, estadísticas y estado del servicio |

El detalle de cada módulo está en [docs/codigo/02-modulos.md](docs/codigo/02-modulos.md).

## 2. Tecnologías

| Componente | Tecnología |
|---|---|
| Aplicación | NestJS 11, TypeScript |
| Base de datos | PostgreSQL 18 con Prisma 7.10 (`@prisma/adapter-pg`) |
| Colas | Redis 7 con BullMQ |
| Inteligencia artificial | OpenAI Responses API |
| Canales | WhatsApp Cloud API, Messenger e Instagram (Graph API de Meta, `v26.0`) |
| Correo | IMAP (reservas web) y Resend (recuperación de contraseña) |
| Pruebas | Jest (unitarias e integración con PostgreSQL temporal) |
| Despliegue | Docker (imagen Node 24) en Dokploy |

## 3. Requisitos

- Node.js 20 o superior y npm. La imagen Docker usa Node 24.
- PostgreSQL 18.
- Redis 7. Con Docker Desktop se levanta con `compose.yaml`: ver [docs/redis-docker.md](docs/redis-docker.md).
- Cuenta de Resend. `RESEND_API_KEY` es obligatoria incluso en desarrollo; sin ella la aplicación no arranca.
- Para los canales y Samanta: credenciales de la app de Meta y una clave de OpenAI.

## 4. Puesta en marcha local

```powershell
npm install
Copy-Item .env.example .env        # Linux o Mac: cp .env.example .env
docker compose up -d redis         # Redis local para las colas
npx prisma generate                # cliente de Prisma (no se versiona)
npx prisma migrate deploy          # aplica las migraciones de prisma/migrations
npx prisma db seed                 # roles, administrador inicial y catálogo de ejemplo
npm run start:dev                  # API en http://localhost:3000
```

**Configuración de `.env` para desarrollo.** `.env.example` es la plantilla de **producción**. Para trabajar
en local:
- `DATABASE_URL` y `REDIS_URL` deben apuntar a los servicios locales;
- `ADMIN_EMAIL` y `ADMIN_PASSWORD` crean el primer administrador y deben definirse antes de ejecutar el
  seed;
- los canales, el correo, Samanta y el envío al propietario se activan solo cuando hacen falta.

> **Un solo entorno con las credenciales reales.** Un backend local y el de producción encendidos a la vez,
> con las mismas credenciales de Meta e IMAP, leen el mismo buzón y envían por el mismo número de WhatsApp.
> Para desarrollar sin interferir con producción, usar `MESSAGING_ENABLED=false`, `EMAIL_ENABLED=false`,
> `OWNER_APPROVAL_ENABLED=false` y `SAMANTA_AUTO_SEND=false`.

**Primer uso:**
1. Iniciar sesión con el administrador del seed.
2. Completar la configuración del restaurante: horarios, WhatsApp del propietario y responsable de
   aprobaciones (un usuario `OWNER`).
3. Aprobar en el catálogo los elementos que Samanta puede ofrecer. El seed los crea en borrador.

## 5. Configuración

Todas las variables, con su valor por defecto, su validación y su efecto, están en
[docs/codigo/05-configuracion.md](docs/codigo/05-configuracion.md). La plantilla comentada es
[.env.example](.env.example).

| Grupo | Variables principales |
|---|---|
| Servidor | `PORT`, `TRUST_PROXY`, `RUN_MIGRATIONS`, `DATABASE_URL`, `REDIS_URL`, `MESSAGING_ENABLED` |
| Autenticación | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `FRONTEND_RESET_PASSWORD_URL` |
| Meta | `WHATSAPP_*`, `MESSENGER_*`, `INSTAGRAM_*`, `META_APP_SECRET` |
| Samanta | `SAMANTA_ENABLED`, `OPENAI_API_KEY`, `SAMANTA_AUTO_ENABLED`, `SAMANTA_AUTO_SEND`, `SAMANTA_AUTO_DELAY_MS`, `SAMANTA_MENU_TOOLS`, `SAMANTA_TIMEOUT_MS` |
| Reservas web | `EMAIL_*`, `WEB_RESERVATION_*` |
| Propietario | `OWNER_APPROVAL_ENABLED`, `OWNER_APPROVAL_TEXT_FALLBACK_ENABLED`, `CUSTOMER_DECISION_TEMPLATES_ENABLED` |
| Fotos de perfil | `CONTACT_PHOTOS_ENABLED`, `CONTACT_PHOTOS_CHANNELS` |

**Validación en producción.** Con `NODE_ENV=production`, que fija la imagen Docker, el backend no arranca si:
- los secretos JWT tienen menos de 32 caracteres o son iguales entre sí;
- `FRONTEND_RESET_PASSWORD_URL` no es una URL `https` pública;
- `RESEND_FROM_EMAIL` usa el dominio `resend.dev`.

## 6. API

El contrato completo para el frontend, ruta por ruta, está en [docs/frontend-api/](docs/frontend-api/README.md),
con una versión en un solo archivo en [docs/frontend-api-completo.md](docs/frontend-api-completo.md).

| Prefijo | Módulo | Uso |
|---|---|---|
| `/auth` | auth | Inicio y cierre de sesión, refresh, usuario actual, recuperación de contraseña |
| `/users` | users | Administración de usuarios y roles (solo `ADMIN`) |
| `/restaurant-config` | restaurant-config | Configuración global del restaurante |
| `/commercial-categories`, `/commercial-items` | commercial | Catálogo comercial y su aprobación |
| `/customers` | customers | Clientes e intereses |
| `/conversations` | messaging | Bandeja: conversaciones, mensajes, lectura, pausa de Samanta y asignación |
| `/conversations/:id/assistant-drafts` | samanta | Borradores de Samanta y su revisión |
| `/reservation-requests` | reservation-requests | Solicitudes de reserva, aprobación y rechazo manual |
| `/reservations` | reservations | Reservas del calendario, notas, reprogramación y estados |
| `/statistics` | statistics | Indicadores de reservas y de Samanta por periodo |
| `/webhooks/whatsapp`, `/webhooks/messenger`, `/webhooks/instagram` | canales | Verificación y recepción de eventos de Meta (firma `X-Hub-Signature-256`) |
| `/health` | health | Estado del proceso y de PostgreSQL (público) |

## 7. Pruebas

```powershell
npm test                 # pruebas unitarias (Jest)
npm run lint:check       # ESLint sin advertencias
npm run build            # compilación
```

Las **pruebas de integración** crean bases temporales `crm_reservations_test_*` en el PostgreSQL local, que se
eliminan al terminar, y simulan Meta, OpenAI e IMAP:

```powershell
$env:RESERVATIONS_INTEGRATION = "1"
node -r dotenv/config --experimental-vm-modules node_modules/jest/bin/jest.js --config ./test/jest-e2e.json
```

Necesitan Redis en marcha. `npm run test:e2e` sin `RESERVATIONS_INTEGRATION` ejecuta también
`test/app.e2e-spec.ts`, que arranca la aplicación completa con el `.env` real. La organización de las pruebas
y las intermitencias conocidas están en [docs/codigo/06-pruebas.md](docs/codigo/06-pruebas.md).

## 8. Despliegue

Producción se ejecuta en un VPS con Dokploy:
- **Imagen:** [Dockerfile](Dockerfile) de dos etapas, sin root.
- **Arranque:** [docker/entrypoint.sh](docker/entrypoint.sh) aplica las migraciones pendientes y arranca la API.
- **Servicios:** PostgreSQL y Redis internos.
- **Dominios:** `api.perucheck.cloud`, que publica solo `/webhooks/*`, y `panel.perucheck.cloud`, para el
  frontend.
- **Réplicas:** **una**.

La guía paso a paso, con variables, webhooks de Meta, plantillas de WhatsApp, actualización y vuelta atrás,
está en [docs/despliegue-dokploy.md](docs/despliegue-dokploy.md).

## 9. Documentación

| Documento | Contenido |
|---|---|
| [docs/codigo/](docs/codigo/README.md) | **Documentación técnica del código fuente**: arquitectura, módulos, modelo de datos, flujos, configuración, pruebas, convenciones, glosario y control de cambios. Incluye el PDF de entrega en `docs/codigo/pdf/` |
| [docs/frontend-api/](docs/frontend-api/README.md) | Contrato HTTP con el frontend |
| `ft-crm/docs/manual-usuario/` | Manual de usuario del CRM, con capturas anotadas (en el repositorio del frontend) |
| [docs/despliegue-dokploy.md](docs/despliegue-dokploy.md) | Despliegue en producción |
| [docs/samanta-carta.md](docs/samanta-carta.md) | Consulta de la carta por Samanta y ajustes de velocidad |
| [docs/samanta-postman.md](docs/samanta-postman.md) | Borradores de Samanta: uso y pruebas con Postman |
| [docs/messaging-core-design.md](docs/messaging-core-design.md) | Diseño de la mensajería central |
| [docs/redis-docker.md](docs/redis-docker.md) | Redis local con Docker en Windows |
| `docs/*-postman.md` | Guías de prueba manual por módulo |
| `docs/sprint-*.md`, `docs/quality-*.md` | Registros históricos de cierre de sprint y calidad |

## 10. Estado del proyecto

Estado técnico respecto de los módulos de la matriz de seguimiento del proyecto. La aprobación formal de
cada módulo corresponde al seguimiento del proyecto.

| Módulo | Estado técnico |
|---|---|
| M1–M6: infraestructura, usuarios y roles, configuración, catálogo, clientes, mensajería | Implementado |
| M7 Samanta: borradores, modo automático, consulta de la carta | Implementado |
| M8 Solicitudes de reserva | Implementado |
| M9 Validación del propietario por WhatsApp | Implementado. Pendiente: recordatorio cuando el propietario no responde |
| M10 Renegociación automática | Pendiente. Una solicitud en «Cambio propuesto» requiere hoy la intervención de una persona |
| M11 Calendario | Implementado |
| M12 Estadísticas | Implementado (`/statistics`) |
| M13 Soporte (tickets) | Pendiente |
| M14 Logs y auditoría | Parcial: registros estructurados en el log; sin visor |
| M15 Página web | Parcial: reservas web por correo IMAP |
| M16 Pruebas y despliegue | En curso: producción en Dokploy |

## 11. Seguridad

- Los secretos solo se definen en variables de entorno, nunca en el repositorio. `.env` está en
  `.gitignore` y no entra en la imagen Docker.
- Contraseñas con bcrypt, y refresh tokens y tokens de recuperación guardados solo como hash SHA-256.
- Límites de intentos en inicio de sesión y recuperación de contraseña, por IP y por cuenta.
- Los webhooks de Meta se validan con la firma `X-Hub-Signature-256` (`META_APP_SECRET`).
- Los registros (logs) usan códigos JSON y no incluyen datos personales, tokens ni contenido de mensajes.
- Samanta solo ofrece elementos activos y aprobados del catálogo, y nunca recibe ni devuelve observaciones
  internas.

## 12. Licencia

Software propietario de EYAQ Systems. No se permite su distribución, modificación o utilización sin
autorización expresa.
