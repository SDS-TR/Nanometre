/**
 * Client ajouté par le salon, sans compte (Loi 25).
 * On ne garde que le nom et un moyen de le joindre : téléphone ou courriel.
 * Le téléphone accepté est un numéro nord-américain à 10 chiffres.
 */

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export type SalonClientDraft = {
  name: string;
  phone?: string | null;
  email?: string | null;
};

export type NormalizedSalonClient = {
  name: string;
  phone: string | null;
  email: string | null;
};

export function normalizeSalonClient(draft: SalonClientDraft): NormalizedSalonClient {
  const name = draft.name.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) {
    throw new Error('Indique le nom du client (2 à 80 caractères).');
  }
  const emailRaw = (draft.email ?? '').trim().toLowerCase();
  const phoneRaw = (draft.phone ?? '').trim();
  const email = emailRaw.length > 0 ? emailRaw : null;
  if (!email && phoneRaw.length === 0) {
    throw new Error('Indique un téléphone ou un courriel.');
  }
  if (email && (email.length > 254 || !EMAIL.test(email))) {
    throw new Error('Courriel invalide.');
  }
  const phone = phoneRaw.length > 0 ? canonicalizePhone(phoneRaw) : null;
  return { name, phone, email };
}

/** Clé de dossier : la même que `client_file_key` en base. */
export function clientFileKey(input: { salonClientId?: string | null; clientId?: string | null; bookingId: string }): string {
  if (input.salonClientId) {
    return `salon:${input.salonClientId}`;
  }
  if (input.clientId) {
    return `user:${input.clientId}`;
  }
  return `guest:${input.bookingId}`;
}

function canonicalizePhone(raw: string): string {
  if (raw.length > 40) {
    throw new Error('Téléphone invalide');
  }
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    digits = digits.slice(1);
  }
  if (digits.length !== 10) {
    throw new Error('Téléphone invalide');
  }
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
