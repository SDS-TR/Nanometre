import { SALON_DOMAIN } from '../domain/salonIdentity';

/**
 * Seam passkeys. Ne pas activer tant que Supabase Auth les laisse en bêta.
 * Le RP ID est le domaine du salon (TODO à confirmer dans salonIdentity). Le changer invaliderait toutes les clés.
 *
 * Phase A : enrôlement proposé aux propriétaires et coiffeurs, passkey ou TOTP (aal2).
 * Phase B : proposition aux clients après la première réservation. Lien magique PKCE en repli.
 * Phase C : connexion passkey d'abord, mot de passe en secours.
 */
export const passkeyRpId = SALON_DOMAIN;

export const passkeysAvailable = false;

export const passkeyPhases = ['A', 'B', 'C'] as const;
