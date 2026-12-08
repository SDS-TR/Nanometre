import { describe, expect, it } from 'vitest';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';

async function repo() {
  const created = createLocalRepository(memoryStore());
  await created.ready;
  return created;
}

describe('ajout d’un client sans compte', () => {
  it('laisse le personnel ajouter un client et le refuse à un client', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(data.addSalonClient({ name: 'Camille Roy', phone: '418 555-0177' })).rejects.toThrow('Accès refusé');
    await expect(data.listSalonClients()).rejects.toThrow('Accès refusé');

    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    const created = await data.addSalonClient({ name: '  Camille   Roy ', phone: '1 (418) 555-0177', email: '' });
    expect(created).toMatchObject({ name: 'Camille Roy', phone: '418 555-0177', email: null });
    expect(await data.listSalonClients()).toEqual([created]);

    const file = (await data.listClients()).find((client) => client.id === `salon:${created.id}`);
    expect(file).toMatchObject({
      name: 'Camille Roy',
      visits: 0,
      phone: '418 555-0177',
      email: null,
      points: null,
      spentHtCents: null,
    });
    await data.saveClientNote(file!.id, 'Nuque courte');
    expect((await data.listClients()).find((client) => client.id === file!.id)?.note).toBe('Nuque courte');

    await data.signIn('karim@lenanometre.ca', 'nanometre');
    expect((await data.listSalonClients()).map((client) => client.id)).toContain(created.id);
    const audit = await data.listAudit();
    const entry = audit.find((item) => item.action === 'ajout_client');
    expect(entry?.detail).toBe('Camille Roy');
    expect(entry?.detail).not.toContain('418');
    expect(entry?.detail).not.toContain('@');
  });

  it('refuse un courriel déjà utilisé, même avec une autre casse', async () => {
    const data = await repo();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await data.addSalonClient({ name: 'Louis Bergeron', email: 'Louis@Exemple.CA' });
    await expect(data.addSalonClient({ name: 'Autre personne', phone: '418 555-0198', email: 'louis@exemple.ca' })).rejects.toThrow(
      'Un client a déjà ce courriel.',
    );
    await expect(data.addSalonClient({ name: 'Alex Gagnon', email: 'alex.gagnon@exemple.ca' })).rejects.toThrow('Un client a déjà ce courriel.');
    await expect(data.addSalonClient({ name: 'Sans contact' })).rejects.toThrow('Indique un téléphone ou un courriel.');
    const second = await data.addSalonClient({ name: 'Marc Simard', phone: '4185550198' });
    expect(second.email).toBeNull();
    expect((await data.listSalonClients()).map((client) => client.name)).toEqual(['Louis Bergeron', 'Marc Simard']);
  });

  it('cache la fiche d’un autre coiffeur et la retrouve après rechargement', async () => {
    const store = memoryStore();
    const data = createLocalRepository(store);
    await data.ready;
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const byOwner = await data.addSalonClient({ name: 'Louis Bergeron', phone: '418 555-0160' });
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    const byBarber = await data.addSalonClient({ name: 'Camille Roy', email: 'camille@exemple.ca' });
    expect((await data.listSalonClients()).map((client) => client.id)).toEqual([byBarber.id]);
    expect((await data.listClients()).some((client) => client.id === `salon:${byOwner.id}`)).toBe(false);

    const reloaded = createLocalRepository(store);
    await reloaded.ready;
    await reloaded.signIn('karim@lenanometre.ca', 'nanometre');
    expect((await reloaded.listSalonClients()).map((client) => client.name)).toEqual(['Camille Roy', 'Louis Bergeron']);
  });
});
