import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { UploadCommercialItemImageDto } from '../dto/commercial-item-image-upload.dto';
import {
  detectImage,
  MAX_IMAGE_BYTES,
  type ImageKind,
} from '../media/media-files';
import { MediaStorageService } from '../media/media-storage.service';
import { prismaCode } from '../messaging/messaging-transaction.service';
import type { UploadedImageFile } from './catalog-photo-upload.interceptor';
import { CommercialItemsService } from './commercial-items.service';
import { normalizeOptionalString } from './commercial.utils';

export const MAX_ITEM_PHOTOS = 5;
const MAX_TRANSACTION_ATTEMPTS = 3;

// The bytes decide: JPEG or PNG, not empty, at most 5 MB (what WhatsApp accepts by link).
export function validateCatalogPhoto(
  file: UploadedImageFile | undefined,
): ImageKind {
  if (!file || !Buffer.isBuffer(file.buffer))
    throw new BadRequestException('Adjunta una foto en el campo file');
  if (file.buffer.length === 0)
    throw new BadRequestException('La foto está vacía');
  if (file.buffer.length > MAX_IMAGE_BYTES)
    throw new BadRequestException('La foto no puede superar 5 MB');
  const kind = detectImage(file.buffer);
  if (!kind)
    throw new BadRequestException('La foto debe ser una imagen JPEG o PNG');
  return kind;
}

// Photos uploaded from the panel. The rows are the same CommercialItemImage the PATCH of an
// item manages by URL; the files live under MEDIA_DIR and are served at /media/catalog.
// Photo changes do not send the item back to DRAFT: they are not text Samanta quotes.
@Injectable()
export class CommercialItemImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: MediaStorageService,
    private readonly items: CommercialItemsService,
  ) {}

  async upload(
    itemId: string,
    file: UploadedImageFile | undefined,
    dto: UploadCommercialItemImageDto,
  ) {
    const kind = validateCatalogPhoto(file);
    // Checked before writing anything, so a request that cannot succeed leaves no file;
    // checked again under the row lock below.
    const count = await this.prisma.commercialItemImage.count({
      where: { commercialItemId: itemId },
    });
    await this.assertItem(this.prisma, itemId);
    if (count >= MAX_ITEM_PHOTOS) throw this.tooMany();
    const stored = await this.storage.saveCatalogImage(file!.buffer, kind);
    try {
      await this.transaction(async (tx) => {
        await this.lockItem(tx, itemId);
        const images = await tx.commercialItemImage.findMany({
          where: { commercialItemId: itemId },
          select: { isPrimary: true, displayOrder: true },
        });
        if (images.length >= MAX_ITEM_PHOTOS) throw this.tooMany();
        // The first photo (or the first one with no primary) becomes the primary.
        const isPrimary =
          dto.isPrimary === 'true' || !images.some((image) => image.isPrimary);
        if (isPrimary)
          await tx.commercialItemImage.updateMany({
            where: { commercialItemId: itemId, isPrimary: true },
            data: { isPrimary: false },
          });
        await tx.commercialItemImage.create({
          data: {
            commercialItemId: itemId,
            url: stored.url,
            altTextEs: normalizeOptionalString(dto.altTextEs),
            isPrimary,
            displayOrder:
              images.reduce(
                (max, image) => Math.max(max, image.displayOrder),
                -1,
              ) + 1,
          },
        });
      });
    } catch (error) {
      // No row points to the file: it must not stay on disk.
      await this.storage.removeCatalogFile(stored.fileName);
      throw error;
    }
    return this.items.findOne(itemId);
  }

  async remove(itemId: string, imageId: string) {
    const orphan = await this.transaction(async (tx) => {
      await this.lockItem(tx, itemId);
      const image = await this.findImage(tx, itemId, imageId);
      await tx.commercialItemImage.delete({ where: { id: image.id } });
      if (image.isPrimary) {
        const next = await tx.commercialItemImage.findFirst({
          where: { commercialItemId: itemId },
          orderBy: [
            { displayOrder: 'asc' },
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
          select: { id: true },
        });
        if (next)
          await tx.commercialItemImage.update({
            where: { id: next.id },
            data: { isPrimary: true },
          });
      }
      // The same URL may also be on another item (added by URL): keep its file then.
      const stillUsed = await tx.commercialItemImage.count({
        where: { url: image.url },
      });
      return stillUsed ? null : image.url;
    });
    // Only after the commit: a rolled-back delete must still find its file.
    const file = orphan ? this.storage.localCatalogFile(orphan) : null;
    if (file) await this.storage.removeCatalogFile(file);
    return this.items.findOne(itemId);
  }

  async setPrimary(itemId: string, imageId: string) {
    await this.transaction(async (tx) => {
      await this.lockItem(tx, itemId);
      const image = await this.findImage(tx, itemId, imageId);
      if (image.isPrimary) return;
      await tx.commercialItemImage.updateMany({
        where: { commercialItemId: itemId, isPrimary: true },
        data: { isPrimary: false },
      });
      await tx.commercialItemImage.update({
        where: { id: image.id },
        data: { isPrimary: true },
      });
    });
    return this.items.findOne(itemId);
  }

  private tooMany() {
    return new ConflictException(
      `Máximo ${MAX_ITEM_PHOTOS} fotos por servicio`,
    );
  }

  private async assertItem(
    client: Prisma.TransactionClient | PrismaService,
    itemId: string,
  ) {
    const item = await client.commercialItem.findUnique({
      where: { id: itemId },
      select: { id: true },
    });
    if (!item) throw new NotFoundException('Elemento comercial no encontrado');
  }

  // Serialises photo changes of one item: the limit of 5 and the single primary hold
  // under concurrent uploads.
  private async lockItem(tx: Prisma.TransactionClient, itemId: string) {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM commercial_items WHERE id = ${itemId} FOR UPDATE`;
    if (!rows.length)
      throw new NotFoundException('Elemento comercial no encontrado');
  }

  private async findImage(
    tx: Prisma.TransactionClient,
    itemId: string,
    imageId: string,
  ) {
    const image = await tx.commercialItemImage.findFirst({
      where: { id: imageId, commercialItemId: itemId },
      select: { id: true, url: true, isPrimary: true },
    });
    if (!image) throw new NotFoundException('Foto no encontrada');
    return image;
  }

  private async transaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(operation, {
          isolationLevel: 'Serializable',
        });
      } catch (error: unknown) {
        const code = prismaCode(error);
        if (code === 'P2034' && attempt < MAX_TRANSACTION_ATTEMPTS) continue;
        if (code === 'P2034' || code === 'P2002')
          throw new ConflictException(
            'La operación comercial entró en conflicto; inténtalo nuevamente',
          );
        if (code === 'P2025') throw new NotFoundException('Foto no encontrada');
        throw error;
      }
    }
  }
}
