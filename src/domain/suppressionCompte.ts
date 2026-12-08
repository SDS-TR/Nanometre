import { SALON_PRIVACY_EMAIL } from './salonIdentity';
import { friendlyError } from './serverMessages';

/** Même mot que la suppression immédiate (`delete-account` et le profil). */
export const CONFIRMATION_SUPPRESSION = 'SUPPRIMER';

/**
 * Même forme que `request_account_deletion` en base :
 * un identifiant, un @, un domaine avec un point, sans espace.
 */
export const COURRIEL_COMPTE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function courrielCompteValide(email: string): boolean {
  return COURRIEL_COMPTE.test(email.trim());
}

export const TITRE_SUPPRESSION = 'Fermer ton compte';

export const EXPLICATION_SUPPRESSION =
  'Tu peux demander la suppression de ton compte depuis cette page, sans réinstaller l’application. Google Play demande cette page en plus de la suppression offerte dans l’app. La Loi 25 te permet de joindre le responsable de la protection des renseignements personnels. La suppression, une fois faite, est irréversible : le compte est fermé et ne se rouvre pas. Les rendez-vous à venir sont annulés. Un rendez-vous déjà payé en ligne se rembourse au salon. Les reçus exigés par la loi fiscale restent six ans, sans ton nom. Les notes du salon sont retirées après 24 mois. Le responsable te répond dans les 30 jours.';

export const INDICATION_CONFIRMATION = 'Écris SUPPRIMER pour confirmer. Tu demandes une suppression irréversible.';

export const LIBELLE_DEMANDE = 'Demander la suppression';

export const MESSAGE_DEMANDE_NOTEE =
  'La demande est notée. Un courriel s’ouvre vers le responsable de la protection des renseignements personnels, sans réinstaller l’application.';

export const MESSAGE_DEMANDE_SANS_COURRIEL =
  'La demande est notée. Le courriel n’a pas pu s’ouvrir sur cet appareil : écris au responsable à l’adresse indiquée.';

export const MESSAGE_LIEN_COURRIEL = 'Le courriel n’a pas pu s’ouvrir sur cet appareil.';

export const LEGENDE_RESPONSABLE = 'Responsable de la protection des renseignements personnels';

export const SUITE_DANS_L_APP =
  'Dans l’app, Profil permet aussi de supprimer le compte tout de suite, mot de passe à l’appui si la session n’est plus récente.';

export const MESSAGE_DEMANDE_IMPOSSIBLE = 'Demande impossible.';

const MESSAGE_COURRIEL = 'Courriel invalide.';
const MESSAGE_CONFIRMATION = 'Écris SUPPRIMER pour confirmer.';

export type PreparationSuppression =
  | { ok: true; email: string; mailto: string }
  | { ok: false; champ: 'courriel' | 'confirmation'; message: string };

export function preparerDemandeSuppression(input: { email: string; confirmation: string }): PreparationSuppression {
  const email = input.email.trim();
  if (!courrielCompteValide(email)) {
    return { ok: false, champ: 'courriel', message: MESSAGE_COURRIEL };
  }
  if (input.confirmation.trim() !== CONFIRMATION_SUPPRESSION) {
    return { ok: false, champ: 'confirmation', message: MESSAGE_CONFIRMATION };
  }
  const mailto = `mailto:${SALON_PRIVACY_EMAIL}?subject=${encodeURIComponent('Suppression de compte')}&body=${encodeURIComponent(`Courriel du compte : ${email}`)}`;
  return { ok: true, email, mailto };
}

export type ResultatDemande =
  | { ok: true; message: string }
  | { ok: false; champ: 'courriel' | 'confirmation' | 'envoi'; message: string };

function texteErreur(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) {
    return reason.message.trim();
  }
  if (typeof reason === 'string' && reason.trim()) {
    return reason.trim();
  }
  return MESSAGE_DEMANDE_IMPOSSIBLE;
}

/**
 * Message montré à l’écran. Une erreur d’envoi inconnue (Postgres, réseau)
 * devient le texte de repli. La confirmation et le courriel illisible restent tels quels.
 */
export function erreurAffichee(result: Extract<ResultatDemande, { ok: false }>): string {
  if (result.champ === 'envoi') {
    return friendlyError(result.message, MESSAGE_DEMANDE_IMPOSSIBLE);
  }
  return result.message;
}

export type ActionsDemande = {
  demander: (email: string) => Promise<void>;
  ouvrirCourriel: (href: string) => Promise<void>;
};

/**
 * Enregistre la demande, puis ouvre le courriel du responsable.
 * Les deux modes passent par `requestAccountDeletion` : en Supabase cela appelle
 * la fonction déjà en place `request_account_deletion`. La suppression immédiate
 * d’une session ouverte reste `delete-account` (écran Profil).
 * La confirmation est exigée avant tout envoi.
 */
export async function envoyerDemandeSuppression(
  input: { email: string; confirmation: string },
  actions: ActionsDemande,
): Promise<ResultatDemande> {
  const prepared = preparerDemandeSuppression(input);
  if (!prepared.ok) {
    return prepared;
  }
  try {
    await actions.demander(prepared.email);
  } catch (reason) {
    return { ok: false, champ: 'envoi', message: texteErreur(reason) };
  }
  try {
    await actions.ouvrirCourriel(prepared.mailto);
  } catch {
    return { ok: true, message: MESSAGE_DEMANDE_SANS_COURRIEL };
  }
  return { ok: true, message: MESSAGE_DEMANDE_NOTEE };
}
