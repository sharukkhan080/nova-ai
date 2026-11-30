import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  DRAFT_CLOUD,
  SARVAM_LANGUAGES,
  type SpeakRequest,
  speakRequestSchema,
  type Transcription,
  type VoiceCloudStatus,
} from '@nova/shared';
import type { Response } from 'express';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SarvamError, SarvamService } from './sarvam.service.js';

/** One recorded turn: up to about a minute of compressed speech. */
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const AUDIO_TYPES = /^audio\/(webm|ogg|wav|x-wav|mpeg|mp4)(;.*)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface UploadedAudio {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/*
 * Cloud voice (Sarvam AI). Session required and CSRF on writes (global guards).
 * Audio and text go to Sarvam only for the caller's own cloud-allowed
 * conversations: a local-only conversation's voice never leaves this computer.
 */
@Controller('voice')
export class VoiceController {
  constructor(
    private readonly sarvam: SarvamService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('cloud')
  status(): VoiceCloudStatus {
    return this.sarvam.status();
  }

  @Post('transcribe')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    // No storage option: multer keeps the upload in memory (file.buffer), never on disk.
    FileInterceptor('audio', { limits: { fileSize: MAX_AUDIO_BYTES } }),
  )
  async transcribe(
    @CurrentAuth() auth: AuthContext,
    @UploadedFile() audio: UploadedAudio | undefined,
    @Body('conversationId') conversationId: unknown,
    @Body('language') language: unknown,
  ): Promise<Transcription> {
    if (!audio?.size) throw new BadRequestException('No audio was received.');
    if (!AUDIO_TYPES.test(audio.mimetype)) throw new BadRequestException('Unsupported audio type.');
    await this.ensureCloud(auth.userId, conversationId);
    const lang =
      typeof language === 'string' && (SARVAM_LANGUAGES as readonly string[]).includes(language)
        ? language
        : undefined;
    return this.call(() => this.sarvam.transcribe(audio.buffer, audio.mimetype, lang));
  }

  /** Speaks a reply: WAV audio. */
  @Post('speak')
  async speak(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(speakRequestSchema)) body: SpeakRequest,
    @Res() res: Response,
  ): Promise<void> {
    await this.ensureCloud(auth.userId, body.conversationId);
    const audio = await this.call(() =>
      this.sarvam.speak(body.text, { speaker: body.speaker, language: body.language }),
    );
    res.status(HttpStatus.OK).type('audio/wav').setHeader('cache-control', 'no-store').send(audio);
  }

  private async ensureCloud(userId: string, conversationId: unknown): Promise<void> {
    // A new conversation the user set to cloud-allowed, not created yet.
    if (conversationId === DRAFT_CLOUD) return;
    if (typeof conversationId !== 'string' || !UUID.test(conversationId)) {
      throw new BadRequestException('A conversation is required.');
    }
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      select: { privacyMode: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    if (conversation.privacyMode !== 'cloud_allowed') {
      throw new ForbiddenException('Cloud voice is not used in local-only conversations.');
    }
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof SarvamError) throw new HttpException(error.message, error.status);
      throw error;
    }
  }
}
