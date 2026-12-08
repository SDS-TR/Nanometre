import type { DashboardPeriod, SalonClosure, SalonDay, ReassignResult, LoyaltyState, PaymentMethod, PaymentStatus, BookingLifecycle, NewBarberInput, NewServiceInput, OnsiteTender } from '../domain';

export type Role = 'client' | 'coiffeur' | 'proprietaire';

export type Salon = {
  name: string;
  tagline: string;
  address: string;
  city: string;
  timezone: string;
  openMinute: number;
  closeMinute: number;
  gstNumber: string;
  qstNumber: string;
  taxNumbersPlaceholder: boolean;
  phone: string;
  onsiteLatePolicy: 'aucun' | 'a_la_prochaine';
  /** Horaires jour par jour (Gestion > Horaires). Absent sur un serveur sans la migration du 12 octobre. */
  week?: SalonDay[];
  /** Vacances et jours fermés à la date. Absent tant que la migration n’est pas appliquée. */
  closures?: SalonClosure[];
  /** Plancher publié par le serveur. Absent tant que la migration n’est pas appliquée. */
  minAppVersion?: string | null;
};

export type Barber = {
  id: string;
  slug: string;
  fullName: string;
  shortName: string;
  specialty: string;
  bio: string;
  years: number;
  photo: string;
  rating: number;
  reviewCount: number;
  sortOrder: number;
  serviceIds: string[];
};

export type Service = {
  id: string;
  slug: string;
  name: string;
  description: string;
  durationMinutes: number;
  priceCents: number;
  photo: string;
  sortOrder: number;
};

export type Review = {
  id: string;
  barberId: string;
  serviceId: string;
  clientName: string;
  serviceName: string;
  stars: number;
  body: string;
  status: 'en_attente' | 'publie' | 'masque';
  date: string;
  /** Rendez-vous noté. Absent pour les avis de démonstration sans visite liée. */
  bookingId?: string | null;
};

export type SessionUser = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  barberId: string | null;
  phone: string | null;
};

export type Account = SessionUser & { password: string; active?: boolean };

export type BookingRecord = {
  id: string;
  clientId: string | null;
  clientName: string;
  barberId: string;
  serviceId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  priceCents: number;
  gstCents: number;
  qstCents: number;
  totalCents: number;
  paymentMethod: PaymentMethod;
  status: BookingLifecycle;
  paymentStatus: PaymentStatus;
  refundedCents: number;
  feeCents: number;
  feeGstCents: number;
  feeQstCents: number;
  feeHtCents: number;
  loyaltyRedeemed: boolean;
  /** Fiche sans compte (`salon_clients`). Un rendez-vous saisi à la main peut la renseigner. */
  salonClientId?: string | null;
  promoCode?: string | null;
  discountCents?: number;
  feeOwingCents?: number;
  createdAt?: string;
  /** Espèces ou carte, une fois le paiement noté au salon. */
  tender?: OnsiteTender | null;
};

export type BookingView = BookingRecord & {
  barberName: string;
  serviceName: string;
  barberPhoto: string;
  servicePhoto: string;
  /** Vrai seulement pour le client du rendez-vous, une fois l’avis enregistré. */
  reviewed?: boolean;
  reviewStars?: number | null;
};

export type SlotView = {
  startMinute: number;
  endMinute: number;
  available: boolean;
  barberId: string | null;
};

export type CreateBookingInput = {
  serviceId: string;
  barberId: string;
  date: string;
  startMinute: number;
  paymentMethod: PaymentMethod;
  redeemReward: boolean;
  promoCode?: string | null;
};

/** Rendez-vous saisi par le salon. Un seul des deux identifiants, ou aucun (nom seul). */
export type ManualBookingInput = {
  clientId: string | null;
  /** Fiche `listSalonClients`, sans compte. */
  salonClientId?: string | null;
  clientName: string;
  serviceId: string;
  barberId: string;
  date: string;
  startMinute: number;
  now?: Date;
};

export type LoyaltyView = LoyaltyState & { cutsPerReward: number };

export interface Repository {
  mode: 'local' | 'supabase';
  ready: Promise<void>;
  subscribe(listener: () => void): () => void;
  getSession(): SessionUser | null;
  signIn(email: string, password: string): Promise<SessionUser>;
  signUp(input: { fullName: string; email: string; password: string }): Promise<SessionUser>;
  sendMagicLink(email: string): Promise<{ demo: boolean }>;
  completeMagicLink(email: string, extra?: { tokenHash?: string; type?: string }): Promise<SessionUser>;
  signOut(): Promise<void>;
  deleteAccount(confirmation: string, password?: string): Promise<void>;
  requestAccountDeletion(email: string): Promise<void>;
  updateProfile(input: { fullName: string; phone: string | null }): Promise<SessionUser>;
  getSalon(): Promise<Salon>;
  getBarbers(): Promise<Barber[]>;
  getServices(): Promise<Service[]>;
  getReviews(barberId: string): Promise<Review[]>;
  getSlots(input: {
    barberId: string | 'any';
    serviceId: string;
    date: string;
    now?: Date;
    /** Rendez-vous du client à ignorer : son ancien créneau redevient proposable. */
    exceptBookingId?: string;
  }): Promise<SlotView[]>;
  getMyBookings(): Promise<BookingView[]>;
  getBooking(id: string): Promise<BookingView>;
  createBooking(input: CreateBookingInput): Promise<BookingView>;
  /** Propriétaire : ajoute un rendez-vous (appel, passage). Toujours payable au salon. */
  createManualBooking(input: ManualBookingInput): Promise<{ id: string }>;
  confirmOnSite(bookingId: string): Promise<BookingView>;
  abandonCheckout(bookingId: string): Promise<void>;
  cancelBooking(bookingId: string, now?: Date): Promise<BookingView>;
  getLoyalty(): Promise<LoyaltyView>;
  submitReview(input: { bookingId: string; stars: number; body: string }): Promise<void>;
  validatePromo(input: { code: string; date: string; subtotalCents: number }): Promise<{ code: string; discountCents: number }>;
  setNotificationOptIn(enabled: boolean): Promise<void>;
  notificationOptIn(): Promise<boolean>;
  listMyNotifications(): Promise<NotificationView[]>;
  getDashboard(input: { anchor: string; period: DashboardPeriod }): Promise<DashboardView>;
  getDay(date: string): Promise<DashboardView>;
  getAgenda(input: { date: string; barberId?: string | null }): Promise<AgendaEntry[]>;
  blockSlot(input: { barberId: string; date: string; startMinute: number; endMinute: number; reason: string }): Promise<void>;
  unblockSlot(blockId: string): Promise<void>;
  moveBooking(input: { bookingId: string; date: string; startMinute: number; now?: Date }): Promise<void>;
  /** Le client connecté change la date ou l’heure d’un de ses rendez-vous confirmés. */
  rescheduleMyBooking(input: { bookingId: string; date: string; startMinute: number; now?: Date }): Promise<BookingView>;
  honorBooking(bookingId: string): Promise<void>;
  cancelClientBooking(bookingId: string): Promise<void>;
  listPayments(input: { from: string; to: string }): Promise<PaymentLine[]>;
  /** Propriétaire : note qu’un rendez-vous a été payé au salon, espèces ou carte, pour le montant dû. */
  recordOnsitePayment(input: { bookingId: string; tender: OnsiteTender; amountCents: number }): Promise<void>;
  refundFee(bookingId: string): Promise<void>;
  listClients(): Promise<ClientFile[]>;
  saveClientNote(clientId: string, note: string): Promise<void>;
  /** Personnel : ajoute un client sans compte. `id` peut servir à un rendez-vous saisi à la main. */
  addSalonClient(input: SalonClientInput): Promise<SalonClient>;
  /** Personnel : fiches sans compte visibles pour cette personne. */
  listSalonClients(): Promise<SalonClient[]>;
  listStaffReviews(): Promise<Review[]>;
  moderateReview(reviewId: string, status: Review['status']): Promise<void>;
  listPromos(): Promise<PromoView[]>;
  savePromo(promo: PromoView): Promise<void>;
  listTeam(): Promise<TeamMember[]>;
  setMemberRole(userId: string, role: Role): Promise<void>;
  setMemberActive(userId: string, active: boolean): Promise<void>;
  inviteMember(input: { fullName: string; email: string; role: Role; barberId: string | null }): Promise<{ invited: true }>;
  updateSalonSettings(input: { openMinute: number; closeMinute: number; onsiteLatePolicy: Salon['onsiteLatePolicy']; force?: boolean }): Promise<Salon>;
  updateService(input: { serviceId: string; priceCents: number }): Promise<void>;
  /** Propriétaire : jours ouverts et heures du salon. `force` passe outre les rendez-vous hors des nouvelles heures. */
  setSalonHours(input: { week: SalonDay[]; force?: boolean }): Promise<Salon>;
  /**
   * Propriétaire : ferme le salon sur une date ou une période (vacances).
   * `force` garde les rendez-vous déjà pris et avertit les clients.
   */
  addSalonClosure(input: { startsOn: string; endsOn: string; reason: string; force?: boolean }): Promise<Salon>;
  /** Propriétaire : retire une fermeture. Les créneaux de ces dates redeviennent réservables. */
  removeSalonClosure(closureId: string): Promise<Salon>;
  setBarberWeekday(input: { barberId: string; weekday: number; open: boolean }): Promise<void>;
  listAudit(): Promise<AuditEntry[]>;
  getBarberSetup(): Promise<BarberSetup[]>;
  setBarberService(input: { barberId: string; serviceId: string; eligible: boolean }): Promise<void>;
  setPushToken(token: string): Promise<void>;
  /** Propriétaire : toutes les chaises, retirées comprises. */
  listManagedBarbers(): Promise<ManagedBarber[]>;
  createBarber(input: NewBarberInput): Promise<{ id: string }>;
  /** Archive la chaise. Refusé s’il reste des rendez-vous à venir. */
  archiveBarber(barberId: string): Promise<{ deactivatedAccounts: number }>;
  reactivateBarber(barberId: string): Promise<void>;
  /** Propriétaire : toutes les prestations, retirées comprises. */
  listManagedServices(): Promise<ManagedService[]>;
  createService(input: NewServiceInput): Promise<{ id: string }>;
  archiveService(serviceId: string): Promise<void>;
  /** N-4 : `barberIds` ajoute des coiffeurs actifs à la prestation avant de la réactiver. */
  reactivateService(serviceId: string, barberIds?: string[]): Promise<void>;
  /** Propriétaire : nom, description et durée. Les rendez-vous déjà pris gardent leur durée. */
  updateServiceDetails(input: { serviceId: string; name: string; description: string; durationMinutes: number }): Promise<void>;
  /** Propriétaire : changements de prix d’une prestation, du plus récent au plus ancien. */
  listPriceHistory(serviceId: string): Promise<PriceHistoryEntry[]>;
  /** Propriétaire : passe les rendez-vous à venir d’une chaise à une autre quand c’est possible. */
  reassignBarberBookings(input: { fromBarberId: string; toBarberId: string }): Promise<ReassignResult>;
  /** Mode démo seulement : remet les données de démo à neuf. Absent sur Supabase. */
  resetDemo?: () => Promise<void>;
}

export type PriceHistoryEntry = { id: string; at: string; oldCents: number; newCents: number };

export type ManagedBarber = {
  id: string;
  slug: string;
  fullName: string;
  shortName: string;
  specialty: string;
  photo: string;
  sortOrder: number;
  active: boolean;
  weekdays: number[];
  serviceIds: string[];
  upcomingCount: number;
  /** Comptes coiffeur actifs ou invités liés à la chaise. */
  accountCount: number;
};

export type ManagedService = Service & {
  active: boolean;
  barberIds: string[];
  upcomingCount: number;
};

export type BarberSetup = {
  barberId: string;
  weekdays: number[];
  serviceIds: string[];
};

export type DashboardView = {
  from: string;
  to: string;
  cuts: number;
  booked: number;
  cancelled: number;
  occupancy: number;
  revenueHtCents: number | null;
  revenueTtcCents: number | null;
  perBarber: { name: string; cuts: number; cancelled: number; occupancy: number; revenueHtCents: number | null }[];
  topServices: { name: string; count: number; revenueHtCents: number | null }[];
};

export type AgendaEntry = {
  kind: 'booking' | 'block';
  id: string;
  barberId: string;
  barberName: string;
  serviceId: string | null;
  durationMinutes: number | null;
  startMinute: number;
  endMinute: number;
  title: string;
  subtitle: string;
  status?: BookingLifecycle;
  priceLabel: string | null;
  canHonor: boolean;
  canMove: boolean;
  canCancel: boolean;
  /** Confirmé et encore à encaisser au comptoir. Absent tant que la migration n’est pas appliquée. */
  payAtSalon?: boolean;
};

export type PaymentLine = {
  bookingId: string;
  date: string;
  clientName: string;
  label: string;
  method: PaymentMethod;
  status: PaymentStatus;
  bookingStatus: BookingLifecycle;
  tender: OnsiteTender | null;
  amountCents: number;
  feeCents: number;
  refundedCents: number;
  feeRefunded: boolean;
};

export type ClientFile = {
  id: string;
  name: string;
  visits: number;
  note: string;
  points: number | null;
  stamps: number | null;
  spentHtCents: number | null;
  /** Présents pour une fiche ajoutée par le salon, sans compte. */
  phone?: string | null;
  email?: string | null;
  history: { id?: string; date: string; serviceName: string; barberName: string; priceLabel: string | null; status: string }[];
};

/** Client sans compte. `id` est l'identifiant de la fiche, sans le préfixe `salon:` du dossier. */
export type SalonClient = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
};

export type SalonClientInput = {
  name: string;
  phone?: string | null;
  email?: string | null;
};

export type PromoView = {
  code: string;
  discountType: 'percent' | 'amount';
  value: number;
  startsOn: string;
  endsOn: string;
  usageLimit: number | null;
  usageCount: number;
  active: boolean;
};

export type TeamMember = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  barberId: string | null;
  active: boolean;
};

export type AuditEntry = { id: string; action: string; detail: string; at: string };

export type NotificationView = {
  id: string;
  kind: string;
  title: string;
  body: string;
  path: string;
  sendAt: string;
  status: string;
};
