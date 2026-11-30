import { Injectable } from '@nestjs/common';

/** Source of "now". Injected so tests can pin time (briefings, reminders, the scheduler). */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
