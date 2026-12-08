-- Adresse officielle confirmée par Daouda :
-- 8812, rue Hochelaga, Montréal (Québec) H1L 2M9.
-- Ne met à jour que la ligne du catalogue qui porte encore l’adresse de démonstration.

update public.salon_settings
set
  address = '8812, rue Hochelaga',
  city = 'Montréal (Québec) H1L 2M9'
where id = 1
  and address = '425, rue Saint-Vallier Ouest'
  and city = 'Québec (Québec) G1K 1K8';
