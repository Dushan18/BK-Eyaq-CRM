import { IsIn, ValidateIf } from 'class-validator';
import {
  STATISTICS_PERIODS,
  type StatisticsPeriod,
} from '../statistics/statistics-period';
import { provided } from './reservation-common.dto';

export class StatisticsQueryDto {
  // Current day, week or calendar month of the restaurant; month by default.
  @ValidateIf(provided)
  @IsIn(STATISTICS_PERIODS)
  period?: StatisticsPeriod;
}
