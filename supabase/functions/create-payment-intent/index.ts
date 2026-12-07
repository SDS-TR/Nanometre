import { serve } from '../_shared/serve.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// Le salon n’encaisse plus en ligne. Aucun PaymentIntent n’est créé, même avec une session valide.
serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'Méthode refusée.' }, 405);
  }
  const authorization = req.headers.get('Authorization');
  if (!authorization) {
    return json({ error: 'Connecte-toi pour continuer.' }, 401);
  }
  return json({ error: 'Le paiement en ligne n’est plus offert. Paie au salon.' }, 410);
});
