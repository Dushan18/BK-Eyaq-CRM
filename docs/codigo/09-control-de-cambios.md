# Control de cambios

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 09 — Control de cambios |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Versiones de esta documentación](#1-versiones-de-esta-documentación)
2. [Fuentes y criterio](#2-fuentes-y-criterio)
3. [Historial del sistema](#3-historial-del-sistema)
4. [Migraciones de base de datos](#4-migraciones-de-base-de-datos)

## 1. Versiones de esta documentación

*Tabla 1. Versiones de la documentación del código.*

| Versión | Fecha | Descripción |
|---|---|---|
| 1.0 | 09/12/2026 | Versión inicial de `docs/codigo/`, elaborada sobre el commit `086fd27` |

## 2. Fuentes y criterio

El historial del sistema se obtiene de `git log` de la rama `main` (fecha de autor) y de las
carpetas de [prisma/migrations/](../../prisma/migrations/). Los módulos afectados se deducen de los
directorios de `src/` modificados en cada commit (`git show --name-only`). Los mensajes de commit se
reproducen literalmente; la descripción del alcance procede de los archivos modificados, no de una
interpretación de su contenido. Los commits no incluyen etiquetas de versión.

## 3. Historial del sistema

*Tabla 2. Historial de commits agrupado por hito.*

| Fecha | Commit | Mensaje | Migraciones incluidas | Módulos de `src/` modificados y otros cambios |
|---|---|---|---|---|
| 16/08/2026 | `3b83a4c` | feat: initial CRM backend with authentication and user management | `20260730051341_init_auth` | auth, common, config, database, dto, roles, strategies, users |
| 16/08/2026 | `5031fb7` | feat: initial CRM backend with authentication and user management | — | `.env.example`, `README.md` |
| 16/09/2026 | `09b549d` | Modulo de Clientes, Servicios | `20260825000000_add_password_reset_tokens`, `20260902052912_add_restaurant_config`, `20260914051458_add_commercial_catalog`, `20260915053758_add_customers_and_interests` | auth, commercial, common, customers, database, dto, health, restaurant-config, users |
| 22/09/2026 | `d693668` | Modulo de Reservas | `20260916055653_add_reservation_requests_and_reservations` | dto, reservation-requests, reservations |
| 16/10/2026 | `413efeb` | Prueba | `20260922052135_extend_reservation_calendar`, `20260923060201_add_messaging_core`, `20260927000100_whatsapp_transport`, `20260927000200_whatsapp_delivery` | customers, dto, messaging, reservations, whatsapp; se incorpora `compose.yaml` (Redis local) |
| 30/10/2026 | `940c15b` | Samanta | `20261030000000_samanta_drafts` | auth, database, dto, messaging, samanta, strategies |
| 02/11/2026 | `9538556` | Messenger | `20261102060000_messenger_transport` | common, customers, messaging, messenger, whatsapp |
| 04/11/2026 | `5a1f870` | Redes sociales | `20261103000000_utc_timestamps`, `20261104000000_instagram_inbound` | auth, commercial, common, config, customers, database, dto, instagram, messaging, messenger, whatsapp; se incorpora `src/config/production-env.ts` |
| 04/11/2026 | `eca059b` | WhatsApp: identidad por ID de Meta; Instagram: respuestas desde el CRM | `20261105000000_whatsapp_identity` | customers, instagram, messaging, messenger, whatsapp |
| 06/11/2026 | `1c9b139` | Samantha | — | `.env.example` |
| 08/11/2026 | `3bdc112` | Samantha_produccion | `20261108000000_samanta_auto` | common, messaging, samanta, users |
| 08/11/2026 | `7c5b1c7` | BK_Despliegue_v1 | `20261109000000_web_reservations_email` | common, email, messaging, reservations, samanta, whatsapp; se incorporan `Dockerfile` y `docker/entrypoint.sh` |
| 08/11/2026 | `72e14d6` | BK_Despliegue_v1 | — | `docs/frontend-api/04-bandeja-samanta.md` |
| 08/11/2026 | `e1f72fc` | BK_Despliegue_v2 | — | `.env.example` y `docs/frontend-api/` |
| 11/11/2026 | `aa6c3a8` | Version01 | `20261110000000_reservation_request_history`, `20261111000000_samanta_reservation_requests`, `20261112000000_owner_whatsapp_approval`, `20261113000000_owner_whatsapp_replies`, `20261114000000_customer_decision_notice` | dto, messaging, owner-approval, reservation-requests, reservations, restaurant-config, samanta, whatsapp |
| 11/11/2026 | `b96874c` | BK_Despligue_v01 | — | owner-approval; `.dockerignore`, `.env.example`, `README.md`, `docs/despliegue-dokploy.md`, `docs/frontend-api/` |
| 20/11/2026 | `24a37c6` | BK_Despligue_v02 | — | email, owner-approval, whatsapp (`approved-templates.ts`); `docs/despliegue-dokploy.md`, `docs/frontend-api/` |
| 23/11/2026 | `086fd27` | BK_Despligue_v03 | `20261115000000_contact_profile_photos` | contact-photos, customers, dto, messaging, samanta, statistics; se incorporan `src/statistics/`, `src/contact-photos/` y `src/samanta/samanta-catalog.ts` |

### 3.1 Agrupación por hito funcional

*Tabla 3. Hitos funcionales y commits asociados.*

| Hito | Periodo | Commits | Funcionalidad incorporada (según archivos y migraciones) |
|---|---|---|---|
| Acceso y usuarios | 16/08/2026 | `3b83a4c`, `5031fb7` | Autenticación, sesiones, roles y usuarios |
| Configuración, catálogo y clientes | 16/09/2026 | `09b549d` | Recuperación de contraseña, configuración del restaurante, catálogo comercial, clientes e intereses, salud del servicio |
| Reservas | 22/09/2026 – 16/10/2026 | `d693668`, `413efeb` | Solicitudes de reserva, reservas y calendario ampliado |
| Mensajería y WhatsApp | 16/10/2026 | `413efeb` | Núcleo de mensajería, outbox transaccional, WhatsApp y estados de entrega |
| Samanta (borradores) | 30/10/2026 | `940c15b` | Borradores de Samanta con revisión humana |
| Messenger, Instagram y UTC | 02/11/2026 – 04/11/2026 | `9538556`, `5a1f870`, `eca059b` | Messenger, recepción y respuesta de Instagram, sesiones UTC, identidad de WhatsApp por BSUID, validación del entorno de producción |
| Samanta automática y despliegue | 06/11/2026 – 08/11/2026 | `1c9b139`, `3bdc112`, `7c5b1c7`, `72e14d6`, `e1f72fc` | Modo automático, usuario de sistema, reservas de la web por correo, imagen Docker |
| Flujo de aprobación (M8 y M9) | 11/11/2026 | `aa6c3a8`, `b96874c` | Historial de estados, solicitudes registradas por Samanta, envío al propietario, respuestas del propietario y aviso al cliente |
| Ajustes de despliegue | 20/11/2026 | `24a37c6` | Ajustes de plantillas aprobadas, aviso al cliente e importación web |
| Carta, fotos y estadísticas | 23/11/2026 | `086fd27` | Herramientas de consulta de la carta, fotos de perfil y estadísticas |

## 4. Migraciones de base de datos

*Tabla 4. Migraciones en orden de aplicación.*

| N.º | Migración | Commit | Contenido principal |
|---|---|---|---|
| 1 | `20260730051341_init_auth` | `3b83a4c` | Usuarios, roles, sesiones |
| 2 | `20260825000000_add_password_reset_tokens` | `09b549d` | Tokens de recuperación de contraseña |
| 3 | `20260902052912_add_restaurant_config` | `09b549d` | Configuración, horarios e idiomas del restaurante |
| 4 | `20260914051458_add_commercial_catalog` | `09b549d` | Catálogo comercial |
| 5 | `20260915053758_add_customers_and_interests` | `09b549d` | Clientes e intereses |
| 6 | `20260916055653_add_reservation_requests_and_reservations` | `d693668` | Solicitudes de reserva, reservas y secuencias de códigos |
| 7 | `20260922052135_extend_reservation_calendar` | `413efeb` | Responsable de la reserva, notas e historial de reprogramación |
| 8 | `20260923060201_add_messaging_core` | `413efeb` | Conversaciones, mensajes, adjuntos y outbox |
| 9 | `20260927000100_whatsapp_transport` | `413efeb` | Estados `DELIVERED`, `READ` y `UNKNOWN` del mensaje |
| 10 | `20260927000200_whatsapp_delivery` | `413efeb` | Campos de entrega e idempotencia del mensaje; tablas `message_status_events` y `messaging_webhook_rejections` |
| 11 | `20261030000000_samanta_drafts` | `940c15b` | Borradores de Samanta |
| 12 | `20261102060000_messenger_transport` | `9538556` | Identidad de proveedor del cliente y destinatario externo del mensaje |
| 13 | `20261103000000_utc_timestamps` | `5a1f870` | Corrección de fechas a UTC (modifica datos) |
| 14 | `20261104000000_instagram_inbound` | `5a1f870` | Restricción de contacto del cliente ampliada a identidades de Instagram |
| 15 | `20261105000000_whatsapp_identity` | `eca059b` | BSUID, usuario y nombre de perfil de WhatsApp |
| 16 | `20261108000000_samanta_auto` | `3bdc112` | Modo automático (estado `SCHEDULED`, motivo de pausa) y usuario de sistema de Samanta |
| 17 | `20261109000000_web_reservations_email` | `7c5b1c7` | Correos importados, cursor del buzón, `externalReference` y campos de plantilla del mensaje |
| 18 | `20261110000000_reservation_request_history` | `aa6c3a8` | Conversación vinculada e historial de estados |
| 19 | `20261111000000_samanta_reservation_requests` | `aa6c3a8` | Propuesta y solicitud vinculada al borrador |
| 20 | `20261112000000_owner_whatsapp_approval` | `aa6c3a8` | Número del propietario y mensaje de aprobación |
| 21 | `20261113000000_owner_whatsapp_replies` | `aa6c3a8` | Respuestas citadas, botones y resultado de la respuesta |
| 22 | `20261114000000_customer_decision_notice` | `aa6c3a8` | Aviso al cliente |
| 23 | `20261115000000_contact_profile_photos` | `086fd27` | Fotos de perfil |

El contenido principal resume las tablas, columnas, tipos y restricciones que crea cada
`migration.sql`; el detalle exacto está en ese archivo.
