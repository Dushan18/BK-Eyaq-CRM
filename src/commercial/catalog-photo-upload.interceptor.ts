import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_IMAGE_BYTES } from '../media/media-files';

// What multer leaves in the request for `file` (memory storage: the bytes, never a path).
export interface UploadedImageFile {
  buffer: Buffer;
  size: number;
  mimetype?: string;
  originalname?: string;
}

// One file in memory, bounded before it is read whole. multer's own errors are in English
// and a file over the limit would be a 413: the panel gets a 400 in Spanish instead.
const Upload = FileInterceptor('file', {
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1,
    fields: 4,
    fieldSize: 2048,
    parts: 6,
  },
});

export function uploadErrorMessage(error: unknown) {
  if (error instanceof PayloadTooLargeException)
    return 'La foto no puede superar 5 MB';
  return 'Envía una sola foto JPEG o PNG en el campo file';
}

@Injectable()
export class CatalogPhotoUploadInterceptor implements NestInterceptor {
  private readonly upload: NestInterceptor = new Upload();
  async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      // Only multer's parsing can throw here: the handler runs on subscription.
      return await this.upload.intercept(context, next);
    } catch (error) {
      throw new BadRequestException(uploadErrorMessage(error));
    }
  }
}
