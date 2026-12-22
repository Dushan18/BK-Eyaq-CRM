# Documentación técnica del código fuente

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 00 — Índice de la documentación técnica del código |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Propósito](#1-propósito)
2. [Alcance](#2-alcance)
3. [Público objetivo](#3-público-objetivo)
4. [Convenciones del documento](#4-convenciones-del-documento)
5. [Mapa de documentos](#5-mapa-de-documentos)
6. [Orden de lectura recomendado](#6-orden-de-lectura-recomendado)
7. [Referencias a la documentación existente](#7-referencias-a-la-documentación-existente)
8. [Base de la revisión](#8-base-de-la-revisión)

## 1. Propósito

Este conjunto de documentos describe la estructura interna del backend bk-crm del CRM Inteligente
EYAQ Systems: arquitectura, módulos, modelo de datos, flujos de negocio, configuración, pruebas y
convenciones. Constituye la documentación técnica del código que acompaña el acta de entrega del
proyecto y sirve de referencia para su mantenimiento y evolución.

## 2. Alcance

*Tabla 1. Alcance de la documentación.*

| Incluido | Excluido |
|---|---|
| Código de `src/`, `prisma/`, `test/`, `docker/`, `Dockerfile`, `package.json` y `.env.example` | Contratos HTTP detallados (cuerpos, errores, ejemplos): se documentan en [docs/frontend-api](../frontend-api/README.md) |
| Procesos en segundo plano e integraciones externas | Procedimiento de despliegue: se documenta en [despliegue-dokploy.md](../despliegue-dokploy.md) |
| Modelo de datos, migraciones y datos iniciales | Frontend ft-crm |
| Variables de entorno y su validación | Configuración de las cuentas de Meta, OpenAI, Resend y del hosting |
| Pruebas automatizadas y convenciones de desarrollo | Manuales de usuario |

Todo el contenido se ha contrastado con el código del commit indicado en la sección 8. Cuando un
comportamiento no ha podido verificarse, se indica expresamente como «no verificado».

## 3. Público objetivo

Personal técnico responsable del mantenimiento o la ampliación del sistema, en particular el
soporte técnico de EYAQ Systems, que no participó en el desarrollo. Se presupone conocimiento de
TypeScript, NestJS, Prisma y PostgreSQL; no se presupone conocimiento previo del proyecto.

## 4. Convenciones del documento

- Cada documento comienza con una tabla de identificación (no numerada) y, si supera unas 150
  líneas, con una tabla de contenido.
- Las secciones se numeran (1., 1.1, …). Las tablas y figuras se numeran de forma consecutiva dentro
  de cada documento y llevan un pie descriptivo; las figuras con fragmentos de código indican el
  archivo y las líneas de origen.
- Los enlaces a código son relativos al repositorio, por ejemplo
  [owner-approval.service.ts](../../src/owner-approval/owner-approval.service.ts).
- Los identificadores del código (clases, métodos, variables, estados) se escriben en `monoespaciado`
  y sin traducir.
- Los diagramas usan Mermaid y se representan en los visores de Markdown que lo admiten.
- En las tablas de rutas, **A** = ADMIN, **O** = OWNER y **Op** = OPERATOR.
- La terminología sigue el [glosario](08-glosario.md). En particular: «solicitud de reserva»
  (`ReservationRequest`), «reserva» (`Reservation`), «propietario», «Samanta», «outbox
  transaccional» (`messaging_outbox`), «ventana de 24 h» y «plantilla».

## 5. Mapa de documentos

*Tabla 2. Documentos de esta carpeta.*

| Documento | Contenido |
|---|---|
| [01-arquitectura.md](01-arquitectura.md) | Componentes, diagrama general, procesos en segundo plano, integraciones externas, secuencia de arranque, imagen Docker y decisiones de diseño (outbox transaccional, idempotencia, envíos inciertos, ventana de 24 h, puentes entre módulos, UTC, una réplica, validación del entorno) |
| [02-modulos.md](02-modulos.md) | Un apartado por módulo de `src/`: responsabilidad, archivos clave, dependencias, rutas, variables de entorno y puntos de atención |
| [03-modelo-de-datos.md](03-modelo-de-datos.md) | Modelos por dominio, diagrama entidad-relación, claves y restricciones, estados y transiciones, creación y aplicación de migraciones, seed |
| [04-flujos.md](04-flujos.md) | Recorridos paso a paso: mensaje entrante, Samanta automática y solicitud de reserva, aprobación del propietario (M9.1, M9.2, M9.3 y modo de texto temporal), reservas de la web por IMAP, envío saliente y estados de entrega, consulta de la carta, fotos de perfil |
| [05-configuracion.md](05-configuracion.md) | Reglas de lectura, validación en producción y todas las variables de entorno por módulo, con valor por defecto, validación y efecto |
| [06-pruebas.md](06-pruebas.md) | Pruebas unitarias e integración, bases temporales, organización de los casos, simulación de servicios externos, dependencia de Redis y pruebas intermitentes |
| [07-convenciones.md](07-convenciones.md) | Transacciones, idempotencia, manejo de errores, códigos de log, seguridad, estilo e incorporación de módulos y canales |
| [08-glosario.md](08-glosario.md) | Términos del dominio, de mensajería y técnicos; hitos citados en el código |
| [09-control-de-cambios.md](09-control-de-cambios.md) | Versiones de esta documentación, historial de commits y migraciones |
| [img/codigo/](img/codigo/) | Imágenes de fragmentos de código referenciadas como figuras |

## 6. Orden de lectura recomendado

*Tabla 3. Orden de lectura por objetivo.*

| Objetivo | Documentos |
|---|---|
| Visión general del sistema | 01, 08, 04 (secciones 1 a 3) |
| Diagnóstico de una incidencia en producción | 07 (sección 4, códigos de log), 04, 05 |
| Modificación de un módulo existente | 02, 03, 07, 06 |
| Incorporación de un canal o módulo | 07 (secciones 7 y 8), 01 (sección 6), 06 (sección 4) |
| Cambio de configuración o despliegue | 05, [despliegue-dokploy.md](../despliegue-dokploy.md) |

## 7. Referencias a la documentación existente

*Tabla 4. Documentación complementaria del repositorio.*

| Documento | Contenido |
|---|---|
| [README.md](../../README.md) (raíz) | Instalación, ejecución, resumen de rutas e historia funcional por sprint |
| [frontend-api/](../frontend-api/README.md) | Contrato HTTP con el frontend, ruta por ruta (01 a 06) |
| [frontend-api-completo.md](../frontend-api-completo.md) | Versión consolidada en un solo archivo del contrato HTTP |
| [despliegue-dokploy.md](../despliegue-dokploy.md) | Despliegue en Dokploy, variables, webhooks, plantillas de WhatsApp y actualización |
| [messaging-core-design.md](../messaging-core-design.md) | Diseño original del núcleo de mensajería y del outbox |
| [samanta-carta.md](../samanta-carta.md) | Consulta de la carta por Samanta con herramientas |
| [samanta-postman.md](../samanta-postman.md) | Activación y pruebas manuales de Samanta |
| [instagram-webhook.md](../instagram-webhook.md) | Configuración de la aplicación de Meta para Instagram |
| [redis-docker.md](../redis-docker.md) | Redis local con Docker |
| Guías de Postman | [customers](../customers-postman.md), [messaging](../messaging-postman.md), [whatsapp](../whatsapp-postman.md), [messenger](../messenger-postman.md), [reservations](../reservations-postman.md), [reservation-calendar](../reservation-calendar-postman.md) |
| Informes históricos | [quality-2026-10-30.md](../quality-2026-10-30.md), [samanta-validation-2026-10-30.md](../samanta-validation-2026-10-30.md), [sprint-2-closure.md](../sprint-2-closure.md), [sprint-2-demo.md](../sprint-2-demo.md), [sprint-3-progress.md](../sprint-3-progress.md) |

Los informes históricos reflejan el estado del sistema en su fecha; ante una discrepancia prevalece
el código y, para los contratos HTTP, [docs/frontend-api](../frontend-api/README.md).

## 8. Base de la revisión

*Tabla 5. Base de la revisión.*

| Elemento | Valor |
|---|---|
| Rama y commit | `main`, `086fd27` (23/11/2026) |
| Migraciones | 23, de `20260730051341_init_auth` a `20261115000000_contact_profile_photos` |
| Pruebas unitarias | 59 suites y 915 pruebas aprobadas el 09/12/2026 (`npx jest`) |
| Comprobación de tipos | `npx tsc --noEmit -p tsconfig.build.json` sin errores el 09/12/2026 |
| Pruebas de integración | No ejecutadas en esta revisión |
