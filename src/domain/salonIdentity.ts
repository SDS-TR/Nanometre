/**
 * Identité publique du salon. Un seul endroit à modifier.
 *
 * La ville est confirmée par Daouda : Montréal, 8812, rue Hochelaga, H1L 2M9.
 * Le domaine reste à faire confirmer.
 */

export const SALON_NAME = 'Le Nanomètre';
export const SALON_TAGLINE = 'Barbier pour hommes';
export const SALON_ADDRESS = '8812, rue Hochelaga';

/** Confirmée. Province et code postal inclus, comme la colonne `city`. */
export const SALON_CITY = 'Montréal (Québec) H1L 2M9';

export const SALON_PHONE = '418 555-0199';

// TODO à confirmer : domaine du site. Valeur en place : les liens actuels de l’application.
export const SALON_DOMAIN = 'lenanometre.ca';

/** Ville confirmée par Daouda. */
export const salonCityConfirmed = true;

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

/**
 * Responsable de la protection des renseignements personnels (Loi 25).
 * Courriel confirmé, celui de la politique de confidentialité.
 * Distinct de salonContactEmail(), qui suit le domaine du site.
 */
export const SALON_PRIVACY_EMAIL = 'carpananometre@gmail.com';

/** Pied de page du profil. La ville confirmée, sans le code postal. */
export function salonProfileCaption(): string {
  if (!salonCityConfirmed) {
    return `${SALON_NAME} · prix en dollars canadiens`;
  }
  const locality = SALON_CITY.split(' (')[0] ?? SALON_CITY;
  return `${SALON_NAME} · ${locality} · prix en dollars canadiens`;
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
