import type { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth/auth.guards';

export const routes: Routes = [
  {
    // The chat workspace; the open conversation is the `conversation` query parameter.
    path: '',
    pathMatch: 'full',
    canActivate: [authGuard],
    title: 'EVA',
    loadComponent: () => import('./pages/chat/chat-page').then((m) => m.ChatPage),
  },
  {
    path: 'planning',
    canActivate: [authGuard],
    title: 'Planning · EVA',
    loadComponent: () => import('./pages/planning/planning-page').then((m) => m.PlanningPage),
  },
  {
    path: 'memory',
    canActivate: [authGuard],
    title: 'Memory · EVA',
    loadComponent: () => import('./pages/memory/memory-page').then((m) => m.MemoryPage),
  },
  {
    path: 'activity',
    canActivate: [authGuard],
    title: 'Activity · EVA',
    loadComponent: () => import('./pages/activity/activity-page').then((m) => m.ActivityPage),
  },
  {
    path: 'settings',
    canActivate: [authGuard],
    title: 'Settings · EVA',
    loadComponent: () => import('./pages/settings/settings').then((m) => m.Settings),
  },
  {
    path: 'login',
    canActivate: [guestGuard],
    title: 'Sign in · EVA',
    loadComponent: () => import('./pages/login/login').then((m) => m.Login),
  },
  {
    path: 'register',
    canActivate: [guestGuard],
    title: 'Create account · EVA',
    loadComponent: () => import('./pages/register/register').then((m) => m.Register),
  },
  { path: '**', redirectTo: '' },
];
