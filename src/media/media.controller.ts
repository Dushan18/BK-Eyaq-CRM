import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { mimeTypeOf } from './media-files';
import { MediaStorageService } from './media-storage.service';

// Public on purpose (no JWT): Meta downloads from here the photos the CRM sends, and the
// panel shows them. Only backend-generated names are served; no listing, no paths.
@Controller('media')
export class MediaController {
  constructor(private readonly storage: MediaStorageService) {}

  @Get('catalog/:file')
  async catalog(
    @Param('file') file: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const path = this.storage.catalogPath(file);
    const info = path ? await stat(path).catch(() => null) : null;
    if (!path || !info?.isFile())
      throw new NotFoundException('Archivo no encontrado');
    response.set({
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(createReadStream(path), {
      type: mimeTypeOf(file),
      length: info.size,
    });
  }
}
