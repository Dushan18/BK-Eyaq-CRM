import { Module } from '@nestjs/common';
import { InstagramTransportModule } from '../instagram/instagram-transport.module';
import { MessengerTransportModule } from '../messenger/messenger-transport.module';
import { ContactPhotosConfig } from './contact-photos.config';
import { ContactPhotosService } from './contact-photos.service';
import { MetaProfileClient } from './meta-profile.client';

@Module({
  imports: [InstagramTransportModule, MessengerTransportModule],
  providers: [ContactPhotosConfig, MetaProfileClient, ContactPhotosService],
  exports: [ContactPhotosService],
})
export class ContactPhotosModule {}
