# Glosario

| Campo | Valor |
|---|---|
| Proyecto | CRM Inteligente EYAQ Systems — Sabor Mágico Grill |
| Componente | Backend bk-crm |
| Documento | 08 — Glosario |
| Versión | 1.0 |
| Fecha | 09/12/2026 |
| Estado | Vigente |

## Contenido

1. [Términos del dominio](#1-términos-del-dominio)
2. [Términos de mensajería y Meta](#2-términos-de-mensajería-y-meta)
3. [Términos técnicos](#3-términos-técnicos)
4. [Hitos del proyecto citados en el código](#4-hitos-del-proyecto-citados-en-el-código)

Los términos se ordenan alfabéticamente dentro de cada sección. Entre paréntesis figura el
identificador equivalente en el código cuando existe.

## 1. Términos del dominio

*Tabla 1. Términos del dominio.*

| Término | Definición |
|---|---|
| Aviso al cliente (M9.3) | Mensaje que comunica al cliente la decisión del propietario sobre su solicitud de reserva. Lo genera `CustomerNoticeService` |
| Borrador (`SamantaDraft`) | Respuesta generada por Samanta antes de su envío. Puede ser manual (`MANUAL`, revisado por un operador) o automático (`AUTO`) |
| Catálogo visible | Elementos comerciales activos, aprobados, de una categoría activa, sin promoción vencida ni evento pasado (`visibleItemWhere`). Es lo único que Samanta puede ofrecer |
| Código de reserva | Identificador `R-AAAA-NNNNNN` de una reserva, generado con la secuencia `reservation_code_seq` |
| Código de solicitud | Identificador `RES-AAAA-NNNNNN` de una solicitud de reserva, generado con la secuencia `reservation_request_code_seq` |
| Código web | Identificador `SM-…` que asigna el sitio web a una reserva; se guarda en `externalReference` |
| Configuración del restaurante (`RestaurantConfig`) | Registro único con datos del negocio, zona horaria, horarios, políticas, número del propietario y responsable de aprobación |
| Elemento comercial (`CommercialItem`) | Plato, bebida, servicio, promoción o evento del catálogo |
| Modo automático | Funcionamiento en el que Samanta responde sola a cada mensaje de texto del cliente (`SAMANTA_AUTO_ENABLED`) |
| Modo de texto temporal | Envío de la solicitud de reserva al propietario como texto libre en lugar de plantilla, mientras Meta revisa la plantilla (`OWNER_APPROVAL_TEXT_FALLBACK_ENABLED`) |
| Modo sombra | Modo automático sin envío (`SAMANTA_AUTO_SEND=false`): las respuestas quedan como borradores `READY` para revisión y no se registran solicitudes de reserva |
| Nota CRM | Línea de `comments` que empieza por `CRM: `; la escribe el sistema para el personal y nunca se envía a Samanta |
| Operador | Usuario con rol `OPERATOR`; gestiona conversaciones, clientes, solicitudes y reservas |
| Propietario | Persona que aprueba las solicitudes de reserva desde su WhatsApp personal (`ownerWhatsappNumber`). Sus decisiones se registran a nombre del responsable de aprobación |
| Propuesta de reserva (`reservationProposal`) | Resumen validado por el backend que Samanta envía al cliente para su confirmación explícita |
| Reserva (`Reservation`) | Reserva confirmada del calendario. Se crea al aprobarse una solicitud de reserva o manualmente por un administrador |
| Responsable de aprobación (`approvalResponsibleId`) | Usuario con rol `OWNER` a cuyo nombre se registran las decisiones del propietario por WhatsApp |
| Samanta | Asistente de inteligencia artificial del restaurante. Conversa con los clientes, consulta la carta y propone solicitudes de reserva; no confirma reservas |
| Solicitud de reserva (`ReservationRequest`) | Petición de reserva pendiente de decisión. Puede originarse en Samanta, en la web o manualmente |
| Traspaso (`handOff`) | Pausa de Samanta en una conversación con motivo `SAMANTA_HANDOFF` para que la atienda una persona |
| Usuario de sistema de Samanta (`SAMANTA_USER_ID`) | Usuario inactivo y sin roles que firma los mensajes enviados por el sistema |

## 2. Términos de mensajería y Meta

*Tabla 2. Términos de mensajería y Meta.*

| Término | Definición |
|---|---|
| Adaptador de canal (`MessagingChannelAdapter`) | Implementación de la recepción de un canal: traduce eventos del proveedor a `InboundMessageCommand` |
| BSUID (`whatsappUserId`) | Identificador de usuario con ámbito de empresa que WhatsApp envía en cada mensaje, incluso cuando oculta el teléfono. Meta puede reemplazarlo (`user_changed_user_id`) |
| Canal (`ContactChannel`) | Medio de contacto: `WHATSAPP`, `FACEBOOK` (Messenger), `INSTAGRAM`, `WEBSITE`, `PHONE`, `EMAIL`, `OTHER` |
| Conversación (`Conversation`) | Hilo de mensajes de un cliente en un canal; existe una por cliente y canal |
| Cuarentena | Registro de la huella SHA-256 de un evento de webhook autenticado pero inválido, en `messaging_webhook_rejections`, sin guardar el evento |
| IGSID | Identificador de un usuario de Instagram dentro de una cuenta profesional concreta (`externalContactId`) |
| Plantilla | Mensaje de WhatsApp aprobado previamente por Meta; es el único tipo de mensaje que puede enviarse con la ventana de 24 h cerrada. Su texto se replica en `approved-templates.ts` |
| PSID | Identificador de un usuario de Messenger dentro de una página concreta (`externalContactId`) |
| Recibo de entrega | Notificación de Meta sobre el estado de un mensaje enviado (`sent`, `delivered`, `read`, `failed`) |
| Transporte (`ChannelTransport`) | Implementación del envío de un canal: destinatario, límites, ventana y llamada a la API |
| Ventana de 24 h | Periodo de 24 horas desde el último mensaje del cliente durante el cual Meta permite enviarle texto libre (`SERVICE_WINDOW_MS`) |
| wamid | Identificador de mensaje de WhatsApp (`externalMessageId`); el campo `context.id` de una respuesta contiene el wamid del mensaje citado |
| Watermark | Marca temporal de Messenger que indica que todos los mensajes enviados hasta ese instante se entregaron |
| Webhook | Petición HTTP que Meta envía al backend (`/webhooks/*`) con mensajes y recibos, firmada con `X-Hub-Signature-256` |

## 3. Términos técnicos

*Tabla 3. Términos técnicos.*

| Término | Definición |
|---|---|
| BFF | *Backend for Frontend*: servidor de ft-crm que recibe las peticiones del navegador y llama a bk-crm por la red interna |
| BullMQ | Biblioteca de colas sobre Redis. El backend usa dos colas: `messaging-inbound` y `messaging-outbound` |
| Dispatcher | `MessagingOutboxService`: proceso que publica cada 2 s en BullMQ las filas pendientes del outbox |
| Fencing | Técnica que condiciona cada escritura de un trabajo al token del lease con que se reservó, para que un proceso con un lease vencido no sobrescriba el trabajo de otro |
| Hash de conocimiento (`knowledgeHash`) | Resumen SHA-256 de los datos del restaurante y del catálogo incluidos en el contexto, más una versión de todo el catálogo visible (`catalogueVersion`); si cambia, el borrador queda `STALE` |
| Herramientas de la carta | Funciones de solo lectura que Samanta puede solicitar a OpenAI para consultar el catálogo (`MENU_TOOLS`) |
| Idempotencia | Propiedad por la cual repetir una operación produce el mismo efecto que ejecutarla una vez. Se garantiza con claves únicas en PostgreSQL |
| `Idempotency-Key` | Cabecera HTTP obligatoria al enviar mensajes y generar borradores; identifica la acción para que su repetición no la duplique |
| Lease | Reserva temporal de un trabajo por un proceso, con token y fecha de vencimiento (`processingUntil`, `leaseUntil`) |
| Outbox transaccional (`messaging_outbox`) | Tabla en la que cada mensaje, entrante o saliente, registra en la misma transacción el trabajo pendiente de publicar en BullMQ. Garantiza que ningún mensaje se pierda aunque Redis falle |
| P2034 | Código de Prisma para un conflicto de escritura o interbloqueo en una transacción; se reintenta |
| `Serializable` | Nivel de aislamiento de PostgreSQL usado en las transacciones de escritura; garantiza que las transacciones concurrentes equivalgan a una ejecución en serie |
| UIDVALIDITY | Valor IMAP que identifica la numeración de un buzón; si cambia, los UID anteriores dejan de ser válidos |
| `UNKNOWN` | Estado de un mensaje cuyo envío pudo haberse completado sin confirmación; nunca se reenvía automáticamente |

## 4. Hitos del proyecto citados en el código

*Tabla 4. Hitos citados en comentarios y documentación.*

| Hito | Alcance |
|---|---|
| M8.1 | Conversación vinculada a la solicitud de reserva e historial de estados |
| M8.2 | Solicitudes de reserva registradas por Samanta (propuesta y confirmación) |
| M8.3 | Aprobación y rechazo manual de solicitudes de reserva |
| M9.1 | Envío de solicitudes de reserva al WhatsApp del propietario |
| M9.2 | Procesamiento de las respuestas del propietario |
| M9.3 | Aviso al cliente de la decisión del propietario |
| M10 | Renegociación con el cliente (estado `RENEGOTIATING`); no implementado |
| M12 | Estadísticas del panel |
