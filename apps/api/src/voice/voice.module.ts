import { Module } from '@nestjs/common';
import { SarvamService } from './sarvam.service.js';
import { VoiceController } from './voice.controller.js';

@Module({
  controllers: [VoiceController],
  providers: [SarvamService],
})
export class VoiceModule {}
