import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';

import { RoleCode } from '../../generated/prisma/enums';
import { Roles } from '../auth/decorators/roles.decorator';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UploadCommercialItemImageDto } from '../dto/commercial-item-image-upload.dto';
import {
  CatalogPhotoUploadInterceptor,
  type UploadedImageFile,
} from './catalog-photo-upload.interceptor';
import { CommercialItemImagesService } from './commercial-item-images.service';

// Photos of a catalogue item. Every route answers with the whole item, as GET
// /commercial-items/:id does.
@Controller('commercial-items')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(RoleCode.ADMIN)
export class CommercialItemImagesController {
  constructor(private readonly images: CommercialItemImagesService) {}

  @Post(':id/images')
  @HttpCode(200)
  @UseInterceptors(CatalogPhotoUploadInterceptor)
  upload(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedImageFile | undefined,
    @Body() dto: UploadCommercialItemImageDto,
  ) {
    return this.images.upload(id, file, dto);
  }

  @Delete(':id/images/:imageId')
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('imageId', new ParseUUIDPipe()) imageId: string,
  ) {
    return this.images.remove(id, imageId);
  }

  @Patch(':id/images/:imageId/primary')
  setPrimary(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('imageId', new ParseUUIDPipe()) imageId: string,
  ) {
    return this.images.setPrimary(id, imageId);
  }
}
