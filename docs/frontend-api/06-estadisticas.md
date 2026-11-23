# Estadísticas (M12)

Dos rutas de solo lectura con los agregados de la pantalla Estadísticas. Todo se cuenta en PostgreSQL; las respuestas no traen datos de clientes.

- `GET /statistics/reservations?period=` — pestaña Reservas.
- `GET /statistics/samanta?period=` — pestaña Samanta IA.

**Roles:** ADMIN, OWNER y OPERATOR (los mismos que leen reservas y solicitudes). SUPPORT recibe 403.

## Periodo

`period` es opcional: `today`, `week` o `month`. Por defecto, `month`. Otro valor responde 400.

El backend calcula el periodo con la zona horaria de la configuración del restaurante (`timeZone`; `America/Lima` si no hay configuración):

| `period` | Periodo actual | Periodo anterior | Intervalos del gráfico (`unit`) |
| --- | --- | --- | --- |
| `today` | Hoy, de 00:00 a 00:00 del día siguiente | Ayer | 24 horas (`hour`) |
| `week` | De lunes 00:00 al lunes siguiente | La semana anterior | 7 días (`day`) |
| `month` | Del día 1 al día 1 del mes siguiente (mes calendario, no 30 días) | El mes calendario anterior | Un día por cada día del mes (`day`) |

Toda respuesta incluye el periodo calculado: `period`, `timeZone`, `unit`, `from`, `to`, `previousFrom` y `previousTo` (instantes UTC; `to` y `previousTo` excluidos).

En las series, `key` es la fecha local del intervalo: `"YYYY-MM-DD HH"` por hora o `"YYYY-MM-DD"` por día. La serie trae todos los intervalos del periodo, con 0 donde no hubo registros.

## Qué fecha usa cada métrica

| Métrica | Fecha | Filtro |
| --- | --- | --- |
| Reservas | `reservations.createdAt`: cuando se confirmó la reserva (al aprobar una solicitud o al crearla en el CRM, siempre en `CONFIRMED`) | Sin las `CANCELLED` |
| Solicitudes | `reservation_requests.createdAt` | Todos los estados |
| Respuestas de Samanta | `createdAt` del mensaje saliente del borrador (`outboundMessageId`) | Borradores con mensaje enviado |
| Solicitudes generadas por Samanta | `createdAt` de la solicitud | Solicitudes con borrador de Samanta (`samantaProposal`, M8.2) |
| Derivadas a una persona | `conversations.assistantPausedAt` | `assistantPauseReason = SAMANTA_HANDOFF` |

La fecha de la reserva (`reservationAt`, el día del servicio) no se usa en estas métricas.

## `GET /statistics/reservations`

```json
{
  "period": "month",
  "timeZone": "America/Lima",
  "unit": "day",
  "from": "2026-11-01T05:00:00.000Z",
  "to": "2026-12-01T05:00:00.000Z",
  "previousFrom": "2026-10-01T05:00:00.000Z",
  "previousTo": "2026-11-01T05:00:00.000Z",
  "reservations": {
    "total": 12,
    "previousTotal": 10,
    "series": [{ "key": "2026-11-01", "start": "2026-11-01T05:00:00.000Z", "count": 0 }],
    "byChannel": [{ "channel": "WHATSAPP", "count": 6 }, { "channel": "WEBSITE", "count": 6 }]
  },
  "requests": {
    "total": 20,
    "previousTotal": 15,
    "approvals": { "accepted": 12, "rejected": 3, "pending": 4, "modificationRequested": 1, "cancelled": 1 },
    "services": {
      "top": [{ "commercialItemId": "…", "name": "Cena", "count": 9 }],
      "withService": 12,
      "withoutService": 8
    }
  }
}
```

- **Canal de una reserva:** el `sourceChannel` de su solicitud. Si se creó en el CRM sin solicitud, el `sourceChannel` del cliente. `byChannel` solo trae canales con reservas, de mayor a menor, y su suma es `reservations.total`.
- **Aprobaciones:** `accepted + rejected + pending + cancelled = requests.total`. `pending` cuenta las solicitudes sin decisión final: `INCOMPLETE_DATA`, `READY_TO_SEND`, `SENT_TO_OWNER`, `WAITING_RESPONSE`, `RENEGOTIATING` y `MODIFICATION_REQUESTED`. Las de cambio propuesto también se informan aparte en `modificationRequested`. El estado es el actual de las solicitudes creadas en el periodo.
- **Servicios:** los 5 servicios con más solicitudes del periodo, de mayor a menor. `name` es `nameEs` o, si no hay, `nameEn`; null si el servicio no tiene nombre. `withService` es la base de los porcentajes. Las solicitudes sin servicio se cuentan en `withoutService` y nunca se asignan a un servicio.

## `GET /statistics/samanta`

```json
{
  "period": "month",
  "…": "mismos campos del periodo",
  "replies": { "total": 40, "previousTotal": 20, "series": [] },
  "conversations": { "total": 9, "previousTotal": 9, "byChannel": [{ "channel": "WHATSAPP", "count": 9 }] },
  "generatedRequests": { "total": 4, "previousTotal": 0 },
  "handoffs": { "total": 2, "previousTotal": 1 },
  "resolvedWithoutHuman": null
}
```

- `replies`: respuestas de Samanta enviadas, sean automáticas o aprobadas por el equipo.
- `conversations`: conversaciones distintas con al menos una respuesta de Samanta en el periodo. `byChannel` suma `conversations.total`.
- `handoffs`: conversaciones que Samanta pasó al equipo en el periodo y que **siguen** pausadas por ese motivo. El backend no guarda el historial de pausas, así que no cuenta las que ya se devolvieron a Samanta.
- `resolvedWithoutHuman`: siempre `null`. Todavía no hay un registro fiable de las conversaciones resueltas sin una persona. Muestra «Dato aún no disponible», no un porcentaje.

## Variación respecto del periodo anterior

Cada bloque trae `total` y `previousTotal`. La variación es `(total − previousTotal) / previousTotal`. Si `previousTotal` es 0, no hay porcentaje válido: muestra que no hay registros en el periodo anterior.

La de `pending` no se calcula: el estado de las solicitudes de un periodo anterior cambió desde entonces y no es comparable.
