// Body of each WhatsApp template exactly as Meta approved it (language "es", UTILITY,
// checked on 2026-11-19). The CRM stores this text, filled with the parameters it sends,
// as the message content, so the history shows what the customer or the owner received.
// If a template is edited in Meta, update its body here: the tests check that each sender
// passes exactly as many parameters as the body has placeholders.
export const APPROVED_TEMPLATES = {
  // To the owner (M9.1). Buttons: «Aceptar», «Rechazar», «Proponer cambio» (M9.2).
  ownerApproval:
    'Nueva solicitud de reserva {{1}}\n\nCliente: {{2}}\nFecha: {{3}}\nHora: {{4}}\nPersonas: {{5}}\nServicio: {{6}}\nObservaciones: {{7}}\nOrigen: {{8}}\n\nElige una opción. Con «Proponer cambio», escribe luego la nueva fecha, hora o personas.',
  // To the customer after the owner's decision (M9.3), only with the 24 h window closed.
  ACCEPTED:
    'Hola {{1}}, tu reserva en {{2}} ha sido confirmada.\n\nCódigo de solicitud: {{3}}\nCódigo de reserva: {{4}}\nFecha: {{5}}\nHora: {{6}}\nPersonas: {{7}}\n\n¡Te esperamos!',
  REJECTED:
    'Hola {{1}}, te informamos que tu solicitud de reserva en {{2}} no ha sido aprobada.\n\nCódigo de solicitud: {{3}}\nFecha solicitada: {{4}}\nHora solicitada: {{5}}\n\nGracias por tu comprensión.\nSi deseas consultar otras opciones, puedes escribirnos por este medio.',
  MODIFICATION_REQUESTED:
    'Hola {{1}}, te informamos que tu solicitud de reserva en {{2}} requiere una coordinación adicional.\n\nCódigo de solicitud: {{3}}\nFecha solicitada: {{4}}\nHora solicitada: {{5}}\n\nNuestro equipo se comunicará contigo para coordinar una alternativa.\n\nTu reserva aún no está confirmada.',
  // To the customer of a website request, by the phone given in the form.
  webRequest:
    'Hola {{1}}, hemos recibido tu solicitud de reserva en {{2}}.\n\nCódigo de solicitud: {{3}}\nFecha solicitada: {{4}}\nHora solicitada: {{5}}\n\nTu solicitud está pendiente de aprobación. Te informaremos cuando tengamos una respuesta.\n\nGracias por elegirnos.',
  // To the owner when Samanta hands a conversation to a person: aviso_atencion_personal.
  // Header (fixed text) «Cliente necesita atención», footer «CRM Sabor Mágico Grill» and a
  // «Visitar sitio web» button «Abrir conversación» whose dynamic URL is
  // https://panel.perucheck.cloud/bandeja?c={{1}}, {{1}} being the customer's conversation
  // id (OutboundTemplate.urlButtonParameter). Only the body is stored as the content.
  handoffNotice:
    'Hola, el cliente {{1}} necesita que una persona lo atienda por {{2}}. Samanta dejó de responder en esa conversación.\n\nMotivo: {{3}}\nÚltimo mensaje del cliente: "{{4}}"\n\nPor favor, revisa la Bandeja del CRM para atenderlo.',
} as const;

export type ApprovedTemplate = keyof typeof APPROVED_TEMPLATES;

// Number of distinct placeholders ({{1}}..{{n}}) in a body.
export function placeholderCount(body: string) {
  return new Set(body.match(/\{\{\d+\}\}/g) ?? []).size;
}

// The approved body with {{n}} replaced by parameters[n - 1]. Throws when the count does
// not match: Meta would reject the send (or show the values in the wrong places).
export function renderApprovedTemplate(
  template: ApprovedTemplate,
  parameters: readonly string[],
) {
  const body = APPROVED_TEMPLATES[template];
  if (placeholderCount(body) !== parameters.length)
    throw new Error(
      `La plantilla ${template} espera ${placeholderCount(body)} parámetros y recibió ${parameters.length}`,
    );
  return body.replace(
    /\{\{(\d+)\}\}/g,
    (_, index: string) => parameters[Number(index) - 1],
  );
}
