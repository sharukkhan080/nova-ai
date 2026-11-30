import { DatePipe, DecimalPipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { healthResponseSchema } from '@nova/shared';
import { toHealthView } from './health-view';

@Component({
  selector: 'nova-health-status',
  imports: [DatePipe, DecimalPipe],
  templateUrl: './health-status.html',
  styleUrl: './health-status.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HealthStatus {
  protected readonly health = httpResource(() => '/api/health', {
    parse: (raw) => healthResponseSchema.parse(raw),
  });

  protected readonly view = computed(() =>
    toHealthView(
      this.health.hasValue() ? this.health.value() : undefined,
      this.health.error(),
      this.health.isLoading(),
    ),
  );

  protected refresh(): void {
    this.health.reload();
  }
}
