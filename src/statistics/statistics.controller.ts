import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { RoleCode } from '../../generated/prisma/enums';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { StatisticsQueryDto } from '../dto/statistics.dto';
import { StatisticsService } from './statistics.service';

// Same readers as reservations and requests: the statistics are aggregates of them.
@Controller('statistics')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(RoleCode.ADMIN, RoleCode.OWNER, RoleCode.OPERATOR)
export class StatisticsController {
  constructor(private readonly service: StatisticsService) {}

  @Get('reservations')
  reservations(@Query() query: StatisticsQueryDto) {
    return this.service.reservations(query.period ?? 'month');
  }

  @Get('samanta')
  samanta(@Query() query: StatisticsQueryDto) {
    return this.service.samanta(query.period ?? 'month');
  }
}
