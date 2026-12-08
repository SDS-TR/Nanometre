/**
 * Identité publique du salon. Un seul endroit à modifier.
 *
 * La ville et le domaine restent à faire confirmer par le propriétaire.
 * Les chaînes reprennent les valeurs déjà utilisées dans l’application.
 */

export const SALON_NAME = 'Le Nanomètre';
export const SALON_TAGLINE = 'Barbier pour hommes';
export const SALON_ADDRESS = '425, rue Saint-Vallier Ouest';

// TODO à confirmer : ville du salon. Valeur en place : les données de démo (Québec, code postal inclus).
export const SALON_CITY = 'Québec (Québec) G1K 1K8';

export const SALON_PHONE = '418 555-0199';

// TODO à confirmer : domaine du site. Valeur en place : les liens actuels de l’application.
export const SALON_DOMAIN = 'lenanometre.ca';

/** Passe à true quand le propriétaire confirme la ville, puis mets SALON_CITY à jour. */
export const salonCityConfirmed = false;

/** Passe à true quand le propriétaire confirme le domaine, puis mets SALON_DOMAIN à jour. */
export const salonDomainConfirmed = false;

export function salonSiteOrigin(): string {
  return `https://${SALON_DOMAIN}`;
}

export function salonAuthCallbackUrl(): string {
  return `${salonSiteOrigin()}/auth/callback`;
}

export function salonStaffEmail(localPart: string): string {
  return `${localPart}@${SALON_DOMAIN}`;
}

export function salonContactEmail(): string {
  return salonStaffEmail('karim');
}

/** Pied de page du profil. La ville n’y figure qu’une fois confirmée. */
export function salonProfileCaption(): string {
  if (!salonCityConfirmed) {
    return `${SALON_NAME} · prix en dollars canadiens`;
  }
  return `${SALON_NAME} · ${SALON_CITY} · prix en dollars canadiens`;
}

export function salonPendingNote(): string | null {
  if (!salonCityConfirmed && !salonDomainConfirmed) {
    return 'La ville et le domaine du site sont à confirmer.';
  }
  if (!salonCityConfirmed) {
    return 'La ville est à confirmer.';
  }
  if (!salonDomainConfirmed) {
    return 'Le domaine du site est à confirmer.';
  }
  return null;
}

export type SalonContact = {
  name: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  site: string;
  domain: string;
  pendingNote: string | null;
};

/** Adresse, ville et téléphone viennent du dépôt. Le site et le courriel suivent le domaine central. */
export function salonContactFrom(salon: { name: string; address: string; city: string; phone: string }): SalonContact {
  return {
    name: salon.name,
    address: salon.address,
    city: salon.city,
    phone: salon.phone,
    email: salonContactEmail(),
    site: salonSiteOrigin(),
    domain: SALON_DOMAIN,
    pendingNote: salonPendingNote(),
  };
}
