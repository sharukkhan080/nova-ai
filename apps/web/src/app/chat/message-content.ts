import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { parseMarkdown } from './markdown';

/**
 * A reply's text with its formatting: bold, italics, inline code, lists,
 * headings, quotes, code blocks, tables and http(s) links. Built from parsed
 * data with ordinary template elements — every piece of text is escaped by
 * Angular and no HTML from the reply is ever inserted. Links open in a new tab
 * without access to EVA (noopener, noreferrer).
 */
@Component({
  selector: 'nova-message-content',
  template: `
    <ng-template #inline let-parts>
      @for (part of $any(parts); track $index) {
        @switch (part.kind) {
          @case ('strong') {
            <strong>{{ part.text }}</strong>
          }
          @case ('em') {
            <em>{{ part.text }}</em>
          }
          @case ('code') {
            <code>{{ part.text }}</code>
          }
          @case ('link') {
            <a [href]="part.href" target="_blank" rel="noopener noreferrer">{{ part.text }}</a>
          }
          @default {
            {{ part.text }}
          }
        }
      }
    </ng-template>

    @for (block of blocks(); track $index) {
      @switch (block.kind) {
        @case ('p') {
          <p>
            @for (line of $any(block).lines; track $index; let lastLine = $last) {
              <ng-container *ngTemplateOutlet="inline; context: { $implicit: line }" />
              @if (!lastLine) {
                <br />
              }
            }
          </p>
        }
        @case ('h') {
          <p class="h" [attr.data-level]="$any(block).level">
            <ng-container *ngTemplateOutlet="inline; context: { $implicit: $any(block).inline }" />
          </p>
        }
        @case ('ul') {
          <ul>
            @for (item of $any(block).items; track $index) {
              <li><ng-container *ngTemplateOutlet="inline; context: { $implicit: item }" /></li>
            }
          </ul>
        }
        @case ('ol') {
          <ol>
            @for (item of $any(block).items; track $index) {
              <li><ng-container *ngTemplateOutlet="inline; context: { $implicit: item }" /></li>
            }
          </ol>
        }
        @case ('quote') {
          <blockquote>
            <ng-container *ngTemplateOutlet="inline; context: { $implicit: $any(block).inline }" />
          </blockquote>
        }
        @case ('code') {
          <pre><code>{{ $any(block).text }}</code></pre>
        }
        @case ('table') {
          <div class="table">
            <table>
              <thead>
                <tr>
                  @for (cell of $any(block).header; track $index) {
                    <th>
                      <ng-container *ngTemplateOutlet="inline; context: { $implicit: cell }" />
                    </th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (row of $any(block).rows; track $index) {
                  <tr>
                    @for (cell of row; track $index) {
                      <td>
                        <ng-container *ngTemplateOutlet="inline; context: { $implicit: cell }" />
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    p,
    ul,
    ol,
    blockquote,
    pre,
    .table {
      margin: 0 0 var(--nova-space-2);
    }
    :host > :last-child {
      margin-bottom: 0;
    }
    .h {
      font-weight: 650;
      color: var(--nova-text);
    }
    .h[data-level='1'] {
      font-size: 1.05rem;
    }
    ul,
    ol {
      padding-left: 1.2rem;
    }
    li + li {
      margin-top: 2px;
    }
    li::marker {
      color: var(--nova-accent);
    }
    strong {
      font-weight: 650;
      color: var(--nova-text);
    }
    code {
      padding: 1px 5px;
      border-radius: var(--nova-radius-sm);
      background: rgb(var(--nova-bg-rgb) / 55%);
      font-family: var(--nova-font-mono);
      font-size: 0.82em;
    }
    pre {
      overflow-x: auto;
      padding: var(--nova-space-2) var(--nova-space-3);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-md);
      background: rgb(var(--nova-bg-rgb) / 60%);
    }
    pre code {
      padding: 0;
      background: none;
      white-space: pre;
    }
    blockquote {
      padding-left: var(--nova-space-3);
      border-left: 2px solid rgb(var(--nova-accent-2-rgb) / 60%);
      color: var(--nova-text-muted);
    }
    a {
      color: var(--nova-accent);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    /* Jira issues and GitHub pull requests/issues show as chips (the answer links each key). */
    a[href*='/browse/'],
    a[href*='/pull/'],
    a[href*='/issues/'] {
      display: inline-block;
      padding: 0 8px;
      border: 1px solid rgb(var(--nova-accent-rgb) / 45%);
      border-radius: 999px;
      background: rgb(var(--nova-accent-rgb) / 12%);
      font-weight: 650;
      font-size: 0.92em;
      line-height: 1.5;
      text-decoration: none;
      white-space: nowrap;
    }
    a[href*='/browse/'] {
      border-color: rgb(var(--nova-accent-2-rgb) / 50%);
      background: rgb(var(--nova-accent-2-rgb) / 14%);
      color: var(--nova-text);
    }
    a[href*='/browse/']:hover,
    a[href*='/pull/']:hover,
    a[href*='/issues/']:hover {
      text-decoration: underline;
    }
    .table {
      overflow-x: auto;
    }
    table {
      border-collapse: collapse;
      font-size: 0.82rem;
    }
    th,
    td {
      padding: 4px 10px;
      border-bottom: 1px solid var(--nova-border);
      text-align: left;
      vertical-align: top;
    }
    th {
      color: var(--nova-accent);
      font-weight: 600;
    }
  `,
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MessageContent {
  readonly text = input.required<string>();
  protected readonly blocks = computed(() => parseMarkdown(this.text()));
}
