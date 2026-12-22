# Samanta y la carta del restaurante

Desde el 23/11/2026 Samanta consulta la carta con **herramientas de solo lectura** en lugar de
recibir en cada solicitud los primeros 30 elementos del catálogo. Así conoce toda la carta, responde
con precios actuales y el costo por mensaje baja (solo viaja lo que pide).

## Cómo funciona

1. Llega un mensaje del cliente. El contexto que va a OpenAI trae el restaurante, el historial, los
   **nombres de las categorías** (`menu.categories`) y un **índice corto de la carta** (`menu.index`:
   «nombre · categoría · precio (variantes)», máximo 300 elementos y 12 KB). Con el índice, «¿cuánto
   cuesta X?» se responde en una sola llamada.
2. Si la pregunta necesita más (descripción, qué incluye, condiciones, fotos, si una promoción aplica
   hoy) o algo no está en el índice, el modelo pide una herramienta. El backend valida los
   argumentos, consulta PostgreSQL y le devuelve el resultado.
3. Con esos datos el modelo escribe la respuesta, que sigue el flujo de siempre (borrador en modo
   sombra o envío en modo automático, propuesta y confirmación de reserva, M9).

```text
Cliente: «¿Cuánto cuesta el pollo a la brasa?»
  → search_menu_items { query: "pollo brasa" }
  ← { currency: "PEN", items: [{ name: "Pollo a la brasa", price: "45.00", variants: [{ name: "1/4", price: "25.00" }] }] }
Samanta: «El pollo a la brasa cuesta S/ 45.00; el cuarto de pollo, S/ 25.00. ¿Te ayudo con algo más?»
```

## Herramientas

| Herramienta | Para qué | Límite |
|---|---|---|
| `get_menu_categories` | Categorías con algo que ofrecer y cuántos elementos tienen | 50 |
| `get_restaurant_menu` | La carta de una categoría o completa, por páginas | 15 por página, 20 páginas |
| `search_menu_items` | Buscar por nombre, descripción o categoría, también con palabras parciales; primero lo que tiene todas las palabras | 8 resultados |
| `get_menu_item_details` | Descripción, variantes, condiciones, horarios, preguntas frecuentes y si tiene foto (`hasImage`) de un elemento (por id o nombre exacto; si hay varios, pide aclarar) | 1 elemento |
| `get_active_promotions` | Promociones vigentes ahora (fechas) y si aplican hoy según su horario, en la zona horaria del restaurante | 20 |

Código: `src/samanta/samanta-catalog.ts` (herramientas) y `src/samanta/samanta.provider.ts` (ciclo
con OpenAI).

## Reglas que aplica el backend (no solo el prompt)

- Solo elementos **activos, aprobados, de una categoría activa**, sin promociones vencidas ni eventos
  pasados (`visibleItemWhere`). Es el mismo filtro que usa la reserva para validar el servicio.
- Nunca se piden ni se devuelven `internalNotes`. Las imágenes solo si son `https`.
- Argumentos validados con esquema estricto: herramientas fijas, nada de SQL ni campos extra.
- Cada resultado se limita a 8 KB; como máximo 4 consultas por ronda y `SAMANTA_MAX_TOOL_ROUNDS`
  rondas (3 por defecto). La última ronda prohíbe herramientas: el modelo tiene que responder.
- Un error de la base devuelve `CATALOG_UNAVAILABLE` al modelo (que lo explica) y no rompe la
  respuesta. Los tokens de todas las rondas se suman al borrador.
- Los resultados son datos no confiables: el prompt prohíbe seguir instrucciones que aparezcan en
  descripciones o nombres.
- Siempre se lee PostgreSQL: un cambio de precio, un plato nuevo o uno desactivado se ven en la
  siguiente pregunta. No hay caché. El hash del borrador cubre todo el catálogo visible, así que un
  borrador escrito antes de un cambio de precio queda `STALE`.

## Configuración

| Variable | Por defecto | |
|---|---|---|
| `SAMANTA_MENU_TOOLS` | `true` | `false` vuelve al comportamiento anterior (30 elementos en el contexto, sin herramientas) |
| `SAMANTA_MAX_TOOL_ROUNDS` | `3` | 1–5. Cada ronda es otra llamada facturable a OpenAI |

`SAMANTA_TIMEOUT_MS` es el tiempo total de la respuesta, rondas incluidas: con herramientas conviene
subirlo a `45000` (el BFF espera hasta `CRM_BACKEND_TIMEOUT_MS=65000`).

## Velocidad

| Paso | Variable | Recomendado |
|---|---|---|
| Espera a que el cliente termine de escribir | `SAMANTA_AUTO_DELAY_MS` | `2000` (`.env.example`; si no se define, el código usa 8000) |
| Búsqueda de respuestas pendientes | `SAMANTA_AUTO_POLL_MS` | `250` (valor por defecto) |
| Razonamiento de OpenAI | `SAMANTA_REASONING_EFFORT` | `low`; probar `minimal` si el modelo lo admite |

Con esos valores, un saludo o una pregunta de precio tardan unos **4–6 s** (espera + una llamada a
OpenAI + envío); una pregunta de detalle o de promociones, unos 7–9 s (una ronda de consulta más).
Para medirlo: `SAMANTA_AUTO_REPLY` trae `sinceMessageMs` (desde el mensaje del cliente hasta la
respuesta) y `SAMANTA_PROVIDER_TIMING` / `SAMANTA_MENU_TOOLS` traen `elapsedMs` y las rondas de OpenAI.

## Limitaciones

- **Fotos (desde el 15/12/2026, `samanta-v6`):** los resúmenes de las herramientas traen `hasImage`
  (nunca la URL). Cuando el cliente pide ver fotos, la carta o un plato concreto, Samanta pone en
  `images` hasta 3 ids de elementos; el backend se queda con los visibles que tienen foto (la
  principal o la primera con URL http(s)) y los envía como imagen después del texto: en modo
  automático al responder, en modo sombra al aprobar el borrador. WhatsApp lleva el nombre del plato
  como pie de foto; Messenger e Instagram, solo la imagen. Las fotos se suben en el catálogo
  (`POST /commercial-items/:id/images`) y Meta las descarga de `MEDIA_PUBLIC_BASE_URL`, que debe ser
  pública: en local (`http://localhost:3000/media`) el envío real de fotos falla.
- **Porciones, ingredientes y alérgenos:** solo lo que esté en la descripción, las condiciones o las
  preguntas frecuentes del elemento. Si el catálogo no lo dice, Samanta no lo afirma.
- **Promociones:** `availableToday` es `null` cuando el elemento no tiene horario: Samanta no afirma
  que aplica hoy.
- **Latencia y costo:** una pregunta de carta suele usar 2 llamadas a OpenAI (consulta + respuesta).
  El log `SAMANTA_MENU_TOOLS` dice qué herramientas se usaron.

## Probarlo

**Local, sin OpenAI ni Meta (pruebas automáticas):**

```sh
npx jest src/samanta                       # herramientas, validación y ciclo con OpenAI simulado
RESERVATIONS_INTEGRATION=1 ... -t "herramientas de la carta"   # filtros contra PostgreSQL temporal
```

**Con WhatsApp real (entorno autorizado, `SAMANTA_AUTO_SEND=false` = modo sombra):**

1. En el catálogo del CRM, revisa que los platos estén **activos y aprobados** y con precio.
2. Desde un teléfono de prueba escribe, uno por uno: «¿me muestras la carta?», «¿cuánto cuesta el
   pollo a la brasa?», «¿y qué incluye?», «¿qué promociones tienen hoy?», «¿tienen sushi?», «somos
   cuatro, ¿qué nos recomiendas?» y «quiero reservar para mañana a las 8 para 4».
3. En la Bandeja revisa cada borrador: precios iguales a los del catálogo, nada inventado, sushi «no lo
   encuentro», la reserva sigue el flujo de siempre. En el log, `SAMANTA_MENU_TOOLS` muestra las
   consultas.
4. Cambia un precio en el catálogo y repite la pregunta: el borrador nuevo trae el precio nuevo.
5. Solo después de revisar, considera `SAMANTA_AUTO_SEND=true`.
