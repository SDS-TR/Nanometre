import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLocalRepository } from '../data/localRepository';
import { memoryStore } from '../data/storage';
import { lastWeekdayMessage, settleAction, upcomingWeekdayMessage } from '.';

const FALLBACK = 'Ce jour ne peut pas être modifié.';
const CLASSIQUE = '30000000-0000-4000-8000-000000000001';
const root = path.resolve(import.meta.dirname, '../..');

/** Comme l’écran : occupé pendant l’appel, relâché dans finally, avis si refus. */
async function commeLEcran(action: () => Promise<unknown> | unknown) {
  let busy: string | null = 'jour:marc';
  let notice: string | null = null;
  let outcome: Awaited<ReturnType<typeof settleAction>> = { ok: true };
  try {
    outcome = await settleAction(action, FALLBACK);
    if (!outcome.ok) {
      notice = outcome.message;
    }
  } finally {
    busy = null;
  }
  return { busy, notice, outcome };
}

describe('setBarberWeekday : erreur attrapée', () => {
  it('retient le message du dernier jour et relâche l’écran', async () => {
    const data = createLocalRepository(memoryStore());
    await data.ready;
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const lonely = await data.createBarber({
      fullName: 'Marc Lavoie',
      shortName: 'Marc',
      weekdays: [2],
      serviceIds: [CLASSIQUE],
    });
    const result = await commeLEcran(() => data.setBarberWeekday({ barberId: lonely.id, weekday: 2, open: false }));
    expect(result.busy).toBeNull();
    expect(result.notice).toBe('Marc doit garder au moins un jour de travail.');
    expect(result.outcome).toEqual({ ok: false, message: lastWeekdayMessage('Marc') });
    const setup = (await data.getBarberSetup()).find((item) => item.barberId === lonely.id);
    expect(setup?.weekdays).toEqual([2]);
  });

  it('garde le motif d’un jour qui a encore des rendez-vous', async () => {
    const message = upcomingWeekdayMessage('Ousmane', 1, 3);
    const outcome = await settleAction(() => Promise.reject(new Error(message)), FALLBACK);
    expect(outcome).toEqual({ ok: false, message });
  });

  it('attrape une exception synchrone sans laisser passer le texte brut', async () => {
    const result = await commeLEcran(() => {
      throw new Error('new row for relation "schedules" violates check constraint "schedules_weekday_check"');
    });
    expect(result.busy).toBeNull();
    expect(result.notice).toBe(FALLBACK);
    expect(result.notice).not.toMatch(/constraint|violates|schedules/);
  });

  it('réussit sans message d’erreur', async () => {
    const data = createLocalRepository(memoryStore());
    await data.ready;
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const created = await data.createBarber({
      fullName: 'Marc Lavoie',
      shortName: 'Marc',
      weekdays: [2, 3],
      serviceIds: [CLASSIQUE],
    });
    const outcome = await settleAction(
      () => data.setBarberWeekday({ barberId: created.id, weekday: 3, open: false }),
      FALLBACK,
    );
    expect(outcome).toEqual({ ok: true });
    const setup = (await data.getBarberSetup()).find((item) => item.barberId === created.id);
    expect(setup?.weekdays).toEqual([2]);
  });

  it('l’écran Coiffeurs affiche le refus sous la chaise et relâche les puces', () => {
    const source = readFileSync(path.join(root, 'app/(admin)/admin/gestion/coiffeurs.tsx'), 'utf8');
    const run = source.slice(source.indexOf('const run ='), source.indexOf('const askArchive'));
    const weekday = source.slice(source.indexOf('Jours de travail'), source.indexOf('Prestations'));
    expect(run).toContain('settleAction');
    expect(run).toContain('finally');
    expect(run).toContain('setBusy(null)');
    expect(weekday).toContain('setBarberWeekday');
    expect(weekday).toContain(FALLBACK);
    expect(weekday).toContain("setNotice({ id: barber.id, text, tone: 'error' })");
  });
});
