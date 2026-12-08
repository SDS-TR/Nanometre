import { useState } from 'react';
import { View } from 'react-native';
import { BottomSheet } from '../../../src/components/BottomSheet';
import { Button } from '../../../src/components/Button';
import { Chip } from '../../../src/components/Chip';
import { Header } from '../../../src/components/Header';
import { Input } from '../../../src/components/Input';
import { LignePaiement } from '../../../src/components/LignePaiement';
import { Screen } from '../../../src/components/Screen';
import { StatCard } from '../../../src/components/StatCard';
import { LoadingBlock, StateMessage } from '../../../src/components/StateView';
import { Text } from '../../../src/components/Text';
import type { PaymentLine } from '../../../src/data/types';
import {
  canRecordOnsitePayment,
  extractIncludedTaxes,
  formatCad,
  formatCadInput,
  friendlyError,
  ledgerState,
  matchesLedgerFilter,
  monthTitle,
  parseCadInput,
  paymentDisplayMethod,
  paymentTotals,
  periodBounds,
  shiftMonth,
  teamDate,
  type LedgerFilter,
  type OnsiteTender,
} from '../../../src/domain';
import { useAsync } from '../../../src/hooks/useAsync';
import { useAppState } from '../../../src/providers/AppState';
import { useTheme } from '../../../src/theme';

const FILTERS: { value: LedgerFilter; label: string }[] = [
  { value: 'tous', label: 'Tous' },
  { value: 'impaye', label: 'Impayés' },
  { value: 'paye', label: 'Payés' },
  { value: 'rembourse', label: 'Remboursés' },
];

const EMPTY: Record<LedgerFilter, string> = {
  tous: 'Aucun paiement sur cette période.',
  impaye: 'Aucun impayé sur cette période.',
  paye: 'Aucun paiement reçu sur cette période.',
  rembourse: 'Aucun remboursement sur cette période.',
};

export default function PaiementsScreen() {
  const theme = useTheme();
  const { user, repo } = useAppState();
  const [anchor, setAnchor] = useState(() => teamDate(new Date()));
  const [filter, setFilter] = useState<LedgerFilter>('tous');
  const [selected, setSelected] = useState<PaymentLine | null>(null);
  const [tender, setTender] = useState<OnsiteTender | null>(null);
  const [amountText, setAmountText] = useState('');
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const range = periodBounds(anchor, 'mois');
  const payments = useAsync((repository) => repository.listPayments(range), [range.from, range.to, user?.id]);
  const denied = user?.role !== 'proprietaire';
  const rows = payments.data ?? [];
  const visible = rows.filter((line) => matchesLedgerFilter(line.status, filter));
  const totals = paymentTotals(rows);
  const recordable = selected ? canRecordOnsitePayment(selected) : false;

  function openLine(line: PaymentLine) {
    setError(null);
    setConfirmRefund(false);
    setTender(null);
    setAmountText(formatCadInput(line.amountCents));
    setSelected(line);
  }

  async function record() {
    if (!selected) {
      return;
    }
    if (!tender) {
      setError('Choisis espèces ou carte.');
      return;
    }
    const amountCents = parseCadInput(amountText);
    if (amountCents == null) {
      setError('Montant invalide');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.recordOnsitePayment({ bookingId: selected.bookingId, tender, amountCents });
      setSelected(null);
      payments.reload();
    } catch (reason) {
      setError(friendlyError(reason, 'Paiement impossible.'));
    } finally {
      setBusy(false);
    }
  }

  async function refund() {
    if (!selected) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.refundFee(selected.bookingId);
      setConfirmRefund(false);
      setSelected(null);
      payments.reload();
    } catch (reason) {
      setError(friendlyError(reason, 'Remboursement impossible.'));
    } finally {
      setBusy(false);
    }
  }

  if (denied) {
    return (
      <Screen>
        <Header title="Paiements" />
        <StateMessage title="Accès refusé" body="Les montants et les paiements au salon sont réservés au propriétaire." />
      </Screen>
    );
  }

  const extraction = selected && selected.feeCents > 0 ? extractIncludedTaxes(selected.feeCents) : null;
  const statusLabel = selected ? ledgerState(selected.status).label : '';

  return (
    <Screen>
      <Header title="Paiements" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Historique du mois. Note un paiement quand le client a payé au salon, en espèces ou par carte.
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space[2] }}>
          <Button label="Mois précédent" size="sm" variant="secondary" onPress={() => setAnchor(shiftMonth(anchor, -1))} />
          <Text variant="label-md" accessibilityRole="header">{monthTitle(anchor)}</Text>
          <Button label="Mois suivant" size="sm" variant="secondary" onPress={() => setAnchor(shiftMonth(anchor, 1))} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[3] }}>
          <StatCard label="Encaissé" value={formatCad(totals.collectedCents)} />
          <StatCard label="Impayé" value={formatCad(totals.unpaidCents)} />
          <StatCard label="Remboursé" value={formatCad(totals.refundedCents)} />
          <StatCard label="Frais retenus" value={formatCad(totals.feesCents)} />
        </View>
        <View accessibilityLabel="Filtrer l’historique" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {FILTERS.map((item) => (
            <Chip
              key={item.value}
              label={item.label}
              selected={filter === item.value}
              onPress={() => setFilter(item.value)}
            />
          ))}
        </View>
        {payments.status === 'loading' && !payments.data ? <LoadingBlock /> : null}
        {payments.status === 'error' ? (
          <StateMessage title={payments.error === 'Accès refusé' ? 'Accès refusé' : 'Paiements indisponibles'} body={payments.error ?? ''} />
        ) : null}
        {visible.map((line) => (
          <LignePaiement key={line.bookingId} line={line} onPress={() => openLine(line)} />
        ))}
        {payments.status === 'ready' && visible.length === 0 ? (
          <Text variant="body-sm" color={theme.color.text.muted}>
            {EMPTY[filter]}
          </Text>
        ) : null}
      </View>
      <BottomSheet
        visible={selected != null && !confirmRefund}
        onClose={() => setSelected(null)}
        title={recordable ? 'Noter le paiement' : 'Détail'}
      >
        {selected ? (
          <>
            <Text variant="heading-sm">{selected.clientName}</Text>
            <Text variant="body-md" color={theme.color.text.secondary}>
              {selected.label}
            </Text>
            <Text variant="body-sm">{`Montant ${formatCad(selected.amountCents)} · ${paymentDisplayMethod(selected.method, selected.tender)}`}</Text>
            <Text variant="body-sm">{`État ${statusLabel}`}</Text>
            {selected.feeCents > 0 || selected.refundedCents > 0 ? (
              <Text variant="body-sm">{`Frais ${formatCad(selected.feeCents)} · Remboursé ${formatCad(selected.refundedCents)}`}</Text>
            ) : null}
            {extraction ? (
              <Text variant="caption" color={theme.color.text.muted}>
                {`Frais HT ${formatCad(extraction.netCents)} · TPS ${formatCad(extraction.gstCents)} · TVQ ${formatCad(extraction.qstCents)}`}
              </Text>
            ) : null}
            {recordable ? (
              <>
                <Text variant="body-sm" color={theme.color.text.secondary}>
                  Le client a payé au salon. Le montant est celui du rendez-vous.
                </Text>
                <View accessibilityLabel="Mode de paiement" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                  <Chip label="Espèces" selected={tender === 'especes'} onPress={() => setTender('especes')} />
                  <Chip label="Carte" selected={tender === 'carte'} onPress={() => setTender('carte')} />
                </View>
                <Input
                  label="Montant reçu"
                  value={amountText}
                  onChangeText={setAmountText}
                  keyboardType="decimal-pad"
                  autoComplete="off"
                  placeholder={formatCadInput(selected.amountCents)}
                />
                {error ? (
                  <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
                    {error}
                  </Text>
                ) : null}
                <Button label="Enregistrer le paiement" loading={busy} onPress={() => void record()} />
              </>
            ) : null}
            {selected.feeCents > 0 ? (
              <Button label="Rembourser les frais" variant="destructive" onPress={() => setConfirmRefund(true)} />
            ) : null}
          </>
        ) : null}
      </BottomSheet>
      <BottomSheet visible={confirmRefund} onClose={() => setConfirmRefund(false)} title="Rembourser les frais">
        <Text variant="body-md">
          {selected
            ? `Rembourser ${formatCad(selected.feeCents)} à ${selected.clientName} ? Le frais revient à zéro et le paiement passe à Remboursé. L’action est journalisée.`
            : ''}
        </Text>
        {error ? (
          <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Button label="Confirmer le remboursement" variant="destructive" loading={busy} onPress={() => void refund()} />
        <Button label="Annuler" variant="ghost" onPress={() => setConfirmRefund(false)} />
      </BottomSheet>
    </Screen>
  );
}
