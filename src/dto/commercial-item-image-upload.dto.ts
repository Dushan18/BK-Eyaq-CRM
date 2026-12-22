import { Transform, TransformFnParams } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

// Text fields of the multipart upload (POST /commercial-items/:id/images). The file itself
// arrives in `file` and is validated by its bytes in the service.
export class UploadCommercialItemImageDto {
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  altTextEs?: string;

  // multipart only carries text: "true" or "false".
  @IsOptional()
  @IsIn(['true', 'false'], { message: 'isPrimary debe ser "true" o "false"' })
  isPrimary?: 'true' | 'false';
}
