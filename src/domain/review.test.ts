import { describe, expect, it } from 'vitest';
import {
  REVIEW_ALREADY_MESSAGE,
  REVIEW_BODY_MAX,
  REVIEW_BODY_MESSAGE,
  REVIEW_NOT_HONORED_MESSAGE,
  REVIEW_STARS_MESSAGE,
  reviewRefusal,
} from './review';

const ok = { owned: true, status: 'honore', alreadyReviewed: false, stars: 5, body: 'Très bien.' };

describe('avis du client', () => {
  it('accepte une note de 1 à 5 sur une visite honorée qui est la sienne', () => {
    expect(reviewRefusal(ok)).toBeNull();
    expect(reviewRefusal({ ...ok, stars: 1, body: '   ' })).toBeNull();
  });

  it('refuse un rendez-vous non honoré, inconnu ou qui appartient à quelqu’un d’autre', () => {
    expect(reviewRefusal({ ...ok, owned: false })).toBe(REVIEW_NOT_HONORED_MESSAGE);
    expect(reviewRefusal({ ...ok, status: 'confirme' })).toBe(REVIEW_NOT_HONORED_MESSAGE);
    expect(reviewRefusal({ ...ok, status: 'annule' })).toBe(REVIEW_NOT_HONORED_MESSAGE);
    expect(reviewRefusal({ ...ok, status: null, owned: false })).toBe(REVIEW_NOT_HONORED_MESSAGE);
  });

  it('refuse une seconde note et une note ou un commentaire invalides', () => {
    expect(reviewRefusal({ ...ok, alreadyReviewed: true })).toBe(REVIEW_ALREADY_MESSAGE);
    expect(reviewRefusal({ ...ok, stars: 0 })).toBe(REVIEW_STARS_MESSAGE);
    expect(reviewRefusal({ ...ok, stars: 6 })).toBe(REVIEW_STARS_MESSAGE);
    expect(reviewRefusal({ ...ok, stars: 1.5 })).toBe(REVIEW_STARS_MESSAGE);
    expect(reviewRefusal({ ...ok, body: 'a'.repeat(REVIEW_BODY_MAX + 1) })).toBe(REVIEW_BODY_MESSAGE);
  });
});
