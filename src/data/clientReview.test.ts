import { describe, expect, it } from 'vitest';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';

const ALEX_JULIEN_HONORED = '3ebb956b-0c58-5cf6-928e-2ad03ac3f460';
const ALEX_JULIEN_CONFIRMED = '9d48bb5e-f377-583a-8e4a-4ed32bbc82ff';
const JULIEN = '20000000-0000-4000-8000-000000000002';

async function repo(store = memoryStore()) {
  const created = createLocalRepository(store);
  await created.ready;
  return created;
}

describe('notation d’une visite', () => {
  it('accepte une visite honorée qui est la sienne, une seule fois', async () => {
    const store = memoryStore();
    const data = await repo(store);
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const before = (await data.getMyBookings()).find((booking) => booking.id === ALEX_JULIEN_HONORED);
    expect(before?.status).toBe('honore');
    expect(before?.reviewed).toBe(false);
    await data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 5, body: '  Coupe nette.  ' });
    const after = (await data.getMyBookings()).find((booking) => booking.id === ALEX_JULIEN_HONORED);
    expect(after).toMatchObject({ reviewed: true, reviewStars: 5 });
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 4, body: 'Encore' })).rejects.toThrow(
      'Tu as déjà noté cette visite.',
    );
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 0, body: 'Encore' })).rejects.toThrow(
      'Tu as déjà noté cette visite.',
    );
    const reloaded = await repo(store);
    await reloaded.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const kept = (await reloaded.getMyBookings()).find((booking) => booking.id === ALEX_JULIEN_HONORED);
    expect(kept).toMatchObject({ reviewed: true, reviewStars: 5 });
  });

  it('refuse un rendez-vous non honoré, inconnu, ou celui d’un autre client', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_CONFIRMED, stars: 5, body: 'Trop tôt' })).rejects.toThrow(
      'Tu pourras laisser un avis une fois la coupe honorée.',
    );
    await expect(data.submitReview({ bookingId: '00000000-0000-4000-8000-000000000099', stars: 5, body: 'Inconnu' })).rejects.toThrow(
      'Tu pourras laisser un avis une fois la coupe honorée.',
    );
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 0, body: 'Note' })).rejects.toThrow(
      'Choisis une note entre 1 et 5.',
    );
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 5, body: 'a'.repeat(601) })).rejects.toThrow(
      'Le commentaire dépasse 600 caractères.',
    );
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await expect(data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 1, body: 'Pas le mien' })).rejects.toThrow(
      'Tu pourras laisser un avis une fois la coupe honorée.',
    );
    const untouched = await data.listStaffReviews();
    expect(untouched.some((review) => review.body === 'Pas le mien' || review.body === 'Trop tôt')).toBe(false);
  });

  it('laisse l’avis en attente, puis visible pour la chaise une fois publié', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await data.submitReview({ bookingId: ALEX_JULIEN_HONORED, stars: 4, body: 'Coupe nette.' });
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    expect((await data.listStaffReviews()).some((review) => review.body === 'Coupe nette.')).toBe(false);
    expect((await data.getReviews(JULIEN)).some((review) => review.body === 'Coupe nette.')).toBe(false);
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const pending = (await data.listStaffReviews()).find((review) => review.body === 'Coupe nette.');
    expect(pending).toMatchObject({ status: 'en_attente', stars: 4, clientName: 'Alex Gagnon' });
    await data.moderateReview(pending!.id, 'publie');
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    expect((await data.listStaffReviews()).some((review) => review.body === 'Coupe nette.' && review.status === 'publie')).toBe(true);
    const published = (await data.getReviews(JULIEN)).find((review) => review.body === 'Coupe nette.');
    expect(published).toMatchObject({ status: 'publie', stars: 4, clientName: 'Alex G.' });
  });
});
