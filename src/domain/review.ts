/** Longueur maximale du commentaire, espaces de bord retirés. */
export const REVIEW_BODY_MAX = 600;

export const REVIEW_STARS_MESSAGE = 'Choisis une note entre 1 et 5.';
export const REVIEW_NOT_HONORED_MESSAGE = 'Tu pourras laisser un avis une fois la coupe honorée.';
export const REVIEW_ALREADY_MESSAGE = 'Tu as déjà noté cette visite.';
export const REVIEW_BODY_MESSAGE = 'Le commentaire dépasse 600 caractères.';

/**
 * Refuse un avis qui n’est pas le sien, qui ne porte pas sur une visite honorée,
 * qui a déjà été envoyé, ou dont la note ou le commentaire sont invalides.
 * Un rendez-vous inconnu et celui d’une autre personne reçoivent le même texte.
 */
export function reviewRefusal(input: {
  owned: boolean;
  status: string | null;
  alreadyReviewed: boolean;
  stars: number;
  body: string;
}): string | null {
  if (!input.owned || input.status !== 'honore') {
    return REVIEW_NOT_HONORED_MESSAGE;
  }
  if (input.alreadyReviewed) {
    return REVIEW_ALREADY_MESSAGE;
  }
  if (!Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5) {
    return REVIEW_STARS_MESSAGE;
  }
  if (input.body.trim().length > REVIEW_BODY_MAX) {
    return REVIEW_BODY_MESSAGE;
  }
  return null;
}
