import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CATALOG_FILE, type ImageKind } from './media-files';
import { MediaConfig } from './media.config';

export interface StoredFile {
  fileName: string;
  url: string;
}

// Catalogue photos on the local disk (MEDIA_DIR/catalog/<uuid>.<ext>).
@Injectable()
export class MediaStorageService {
  constructor(private readonly config: MediaConfig) {}

  // Written to a temporary name and renamed: a reader never sees half a file, and a
  // crash leaves only a ".tmp" behind, never a broken photo under its final name.
  async saveCatalogImage(buffer: Buffer, kind: ImageKind): Promise<StoredFile> {
    const directory = this.config.catalogDir;
    await mkdir(directory, { recursive: true });
    const fileName = `${randomUUID()}.${kind.extension}`;
    const target = join(directory, fileName);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, buffer, { flag: 'wx' });
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    return { fileName, url: `${this.config.catalogBaseUrl}/${fileName}` };
  }

  // Absolute path of a served catalogue file, or null for any other name.
  catalogPath(fileName: string): string | null {
    return CATALOG_FILE.test(fileName)
      ? join(this.config.catalogDir, fileName)
      : null;
  }

  // The file behind a URL this backend generated; null for external URLs (or URLs of
  // another MEDIA_PUBLIC_BASE_URL), which are never touched.
  localCatalogFile(url: string): string | null {
    const prefix = `${this.config.catalogBaseUrl}/`;
    if (!url.startsWith(prefix)) return null;
    const name = url.slice(prefix.length);
    return CATALOG_FILE.test(name) ? name : null;
  }

  // Best effort: a file that could not be removed is only wasted space.
  async removeCatalogFile(fileName: string): Promise<void> {
    const path = this.catalogPath(fileName);
    if (path) await rm(path, { force: true }).catch(() => undefined);
  }
}
