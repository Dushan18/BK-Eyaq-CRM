import { Module } from '@nestjs/common';

import { MediaModule } from '../media/media.module';
import { CommercialCategoriesController } from './commercial-categories.controller';
import { CommercialCategoriesService } from './commercial-categories.service';
import { CommercialItemImagesController } from './commercial-item-images.controller';
import { CommercialItemImagesService } from './commercial-item-images.service';
import { CommercialItemsController } from './commercial-items.controller';
import { CommercialItemsService } from './commercial-items.service';

@Module({
  imports: [MediaModule],
  controllers: [
    CommercialCategoriesController,
    CommercialItemsController,
    CommercialItemImagesController,
  ],
  providers: [
    CommercialCategoriesService,
    CommercialItemsService,
    CommercialItemImagesService,
  ],
  exports: [CommercialCategoriesService, CommercialItemsService],
})
export class CommercialModule {}
