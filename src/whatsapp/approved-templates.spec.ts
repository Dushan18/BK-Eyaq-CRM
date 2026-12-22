import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import { EmailConfig } from '../email/email.config';
import { webRequestTemplate } from '../email/web-reservation.service';
import {
  decisionTemplate,
  type DecisionDetails,
} from '../owner-approval/customer-notice.service';
import { OwnerApprovalConfig } from '../owner-approval/owner-approval.config';
import { ownerTemplate } from '../owner-approval/owner-approval.service';
import { HandoffNoticeConfig } from '../owner-approval/handoff-notice.config';
import { handoffNoticeParameters } from '../owner-approval/handoff-notice.service';
import {
  APPROVED_TEMPLATES,
  placeholderCount,
  renderApprovedTemplate,
} from './approved-templates';

jest.mock('../database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// Reads only these values: ConfigService would give priority to process.env.
const config = (values: Record<string, string> = {}) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

const decision = (extra: Partial<DecisionDetails> = {}): DecisionDetails => ({
  name: 'Rosa',
  business: 'Sabor Mágico Grill',
  code: 'RES-2026-000010',
  reservation: 'RSV-2026-000004',
  date: '20/11/2026',
  time: '19:30',
  people: '4 personas',
  peopleCount: '4',
  ...extra,
});

describe('Plantillas de WhatsApp aprobadas en Meta', () => {
  it.each([
    ['ownerApproval', 8],
    ['ACCEPTED', 7],
    ['REJECTED', 5],
    ['MODIFICATION_REQUESTED', 5],
    ['webRequest', 5],
    ['handoffNotice', 4],
  ] as const)('%s tiene {{1}}..{{%i}}, sin huecos', (template, count) => {
    const body = APPROVED_TEMPLATES[template];
    expect(placeholderCount(body)).toBe(count);
    for (let index = 1; index <= count; index++)
      expect(body).toContain(`{{${index}}}`);
  });

  it('no rellena una plantilla con una cantidad distinta de parámetros', () => {
    expect(() => renderApprovedTemplate('webRequest', ['a', 'b'])).toThrow(
      'La plantilla webRequest espera 5 parámetros y recibió 2',
    );
  });

  it('nombres e idioma por defecto: los aprobados en Meta, en "es"', () => {
    const owner = new OwnerApprovalConfig(config());
    expect(owner.template).toBe('aprobacion_reserva_propietario');
    expect(owner.language).toBe('es');
    expect(owner.decisionTemplates).toEqual({
      ACCEPTED: 'reserva_aprobada',
      REJECTED: 'reserva_no_aprobada',
      MODIFICATION_REQUESTED: 'reserva_cambio_propuesto',
    });
    expect(owner.decisionTemplateLanguage).toBe('es');
    const email = new EmailConfig(config());
    expect(email.template).toBe('solicitud_reserva_web');
    expect(email.templateLanguages).toEqual(['es']);
  });

  it('aprobacion_reserva_propietario: 8 parámetros en orden y el texto aprobado', () => {
    const { parameters, content } = ownerTemplate(
      {
        code: 'RES-2026-000010',
        externalReference: null,
        sourceChannel: 'WHATSAPP',
        // 20/11/2026 19:30 in Lima.
        reservationAt: new Date('2026-11-21T00:30:00.000Z'),
        numberOfPeople: 4,
        specialRequirements: 'Mesa junto a la ventana',
        comments: null,
        customer: {
          firstName: 'Lucía',
          lastName: 'Rojas',
          phone: '+51 987 654 321',
          normalizedPhone: '+51987654321',
        },
        commercialItem: { nameEs: 'Menú degustación', nameEn: null },
      },
      'America/Lima',
    );
    expect(parameters).toEqual([
      'RES-2026-000010',
      'Lucía Rojas (+51 987 654 321)',
      'viernes 20/11/2026',
      '19:30',
      '4',
      'Menú degustación',
      'Mesa junto a la ventana',
      'WhatsApp',
    ]);
    expect(content).toBe(
      'Nueva solicitud de reserva RES-2026-000010\n\nCliente: Lucía Rojas (+51 987 654 321)\nFecha: viernes 20/11/2026\nHora: 19:30\nPersonas: 4\nServicio: Menú degustación\nObservaciones: Mesa junto a la ventana\nOrigen: WhatsApp\n\nElige una opción. Con «Proponer cambio», escribe luego la nueva fecha, hora o personas.',
    );
  });

  it('reserva_aprobada: 7 parámetros en orden; personas es solo el número', () => {
    expect(decisionTemplate('ACCEPTED', decision())).toEqual({
      parameters: [
        'Rosa',
        'Sabor Mágico Grill',
        'RES-2026-000010',
        'RSV-2026-000004',
        '20/11/2026',
        '19:30',
        '4',
      ],
      content:
        'Hola Rosa, tu reserva en Sabor Mágico Grill ha sido confirmada.\n\nCódigo de solicitud: RES-2026-000010\nCódigo de reserva: RSV-2026-000004\nFecha: 20/11/2026\nHora: 19:30\nPersonas: 4\n\n¡Te esperamos!',
    });
  });

  it('reserva_no_aprobada: 5 parámetros en orden y el texto aprobado', () => {
    expect(decisionTemplate('REJECTED', decision())).toEqual({
      parameters: [
        'Rosa',
        'Sabor Mágico Grill',
        'RES-2026-000010',
        '20/11/2026',
        '19:30',
      ],
      content:
        'Hola Rosa, te informamos que tu solicitud de reserva en Sabor Mágico Grill no ha sido aprobada.\n\nCódigo de solicitud: RES-2026-000010\nFecha solicitada: 20/11/2026\nHora solicitada: 19:30\n\nGracias por tu comprensión.\nSi deseas consultar otras opciones, puedes escribirnos por este medio.',
    });
  });

  it('reserva_cambio_propuesto: 5 parámetros en orden y el texto aprobado', () => {
    expect(decisionTemplate('MODIFICATION_REQUESTED', decision())).toEqual({
      parameters: [
        'Rosa',
        'Sabor Mágico Grill',
        'RES-2026-000010',
        '20/11/2026',
        '19:30',
      ],
      content:
        'Hola Rosa, te informamos que tu solicitud de reserva en Sabor Mágico Grill requiere una coordinación adicional.\n\nCódigo de solicitud: RES-2026-000010\nFecha solicitada: 20/11/2026\nHora solicitada: 19:30\n\nNuestro equipo se comunicará contigo para coordinar una alternativa.\n\nTu reserva aún no está confirmada.',
    });
  });

  it('aviso al cliente: sin plantilla si falta un valor que esta lleva', () => {
    expect(decisionTemplate('ACCEPTED', decision({ peopleCount: null }))).toBe(
      null,
    );
    expect(decisionTemplate('ACCEPTED', decision({ reservation: null }))).toBe(
      null,
    );
    // Rejecting does not need the reservation code nor the people.
    expect(
      decisionTemplate(
        'REJECTED',
        decision({ reservation: null, peopleCount: null }),
      ),
    ).not.toBe(null);
  });

  it('solicitud_reserva_web: nombre, restaurante, código, fecha y hora; el texto aprobado', () => {
    expect(
      webRequestTemplate({
        name: 'Ana Prueba',
        business: 'Sabor Mágico Grill',
        code: 'RES-2026-000011',
        date: '20/11/2026',
        time: '19:30',
      }),
    ).toEqual({
      parameters: [
        'Ana Prueba',
        'Sabor Mágico Grill',
        'RES-2026-000011',
        '20/11/2026',
        '19:30',
      ],
      content:
        'Hola Ana Prueba, hemos recibido tu solicitud de reserva en Sabor Mágico Grill.\n\nCódigo de solicitud: RES-2026-000011\nFecha solicitada: 20/11/2026\nHora solicitada: 19:30\n\nTu solicitud está pendiente de aprobación. Te informaremos cuando tengamos una respuesta.\n\nGracias por elegirnos.',
    });
  });

  it('aviso_atencion_personal: 4 parámetros en orden y el texto aprobado', () => {
    const parameters = handoffNoticeParameters({
      customerName: 'Rosa Quispe',
      channel: 'WhatsApp',
      reason: 'CUSTOMER_ASKED_PERSON',
      lastMessage: { type: 'TEXT', content: 'Quiero hablar con alguien' },
    });
    expect(parameters).toEqual([
      'Rosa Quispe',
      'WhatsApp',
      'El cliente pidió hablar con una persona',
      'Quiero hablar con alguien',
    ]);
    expect(renderApprovedTemplate('handoffNotice', parameters)).toBe(
      'Hola, el cliente Rosa Quispe necesita que una persona lo atienda por WhatsApp. Samanta dejó de responder en esa conversación.\n\nMotivo: El cliente pidió hablar con una persona\nÚltimo mensaje del cliente: "Quiero hablar con alguien"\n\nPor favor, revisa la Bandeja del CRM para atenderlo.',
    );
    const notice = new HandoffNoticeConfig(config());
    expect(notice.template).toBe('aviso_atencion_personal');
    expect(notice.language).toBe('es');
  });
});
