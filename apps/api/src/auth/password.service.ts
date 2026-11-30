import { Injectable, Logger } from '@nestjs/common';
import argon2 from 'argon2';

/**
 * Argon2id with OWASP's recommended minimum parameters
 * (19 MiB memory, 2 iterations, 1 lane). Hashes are self-describing PHC strings,
 * so parameters can be raised later; `needsRehash` upgrades hashes on login.
 */
const HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return argon2.hash(password, HASH_OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch (error) {
      this.logger.error(`Password hash verification failed: ${(error as Error).message}`);
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, HASH_OPTIONS);
  }

  /**
   * Spends the same work as a real verification when the account does not
   * exist, so response timing does not reveal which emails are registered.
   */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('nova-timing-equaliser-not-a-real-password');
    await this.verify(await this.dummyHash, password);
  }
}
