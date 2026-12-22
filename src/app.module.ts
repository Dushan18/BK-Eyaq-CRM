import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RolesModule } from './roles/roles.module';
import { CommonModule } from './common/common.module';
//import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RestaurantConfigModule } from './restaurant-config/restaurant-config.module';
import { HealthModule } from './health/health.module';
import { CommercialModule } from './commercial/commercial.module';
import { CustomersModule } from './customers/customers.module';
import { ReservationRequestsModule } from './reservation-requests/reservation-requests.module';
import { ReservationsModule } from './reservations/reservations.module';
import { MessagingModule } from './messaging/messaging.module';
import { WhatsAppModule } from './whatsapp/whatsapp.module';
import { SamantaModule } from './samanta/samanta.module';
import { MessengerModule } from './messenger/messenger.module';
import { InstagramModule } from './instagram/instagram.module';
import { EmailModule } from './email/email.module';
import { OwnerApprovalModule } from './owner-approval/owner-approval.module';
import { ContactPhotosModule } from './contact-photos/contact-photos.module';
import { StatisticsModule } from './statistics/statistics.module';
import { MediaModule } from './media/media.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    AuthModule,
    UsersModule,
    RolesModule,
    CommonModule,
    ConfigModule,
    DatabaseModule,
    RestaurantConfigModule,
    HealthModule,
    CommercialModule,
    CustomersModule,
    ReservationRequestsModule,
    ReservationsModule,
    MessagingModule,
    WhatsAppModule,
    MessengerModule,
    InstagramModule,
    SamantaModule,
    EmailModule,
    OwnerApprovalModule,
    ContactPhotosModule,
    StatisticsModule,
    MediaModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
