import { Module } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaStorageService } from './media-storage.service';
import { MediaConfig } from './media.config';

@Module({
  controllers: [MediaController],
  providers: [MediaConfig, MediaStorageService],
  exports: [MediaConfig, MediaStorageService],
})
export class MediaModule {}
