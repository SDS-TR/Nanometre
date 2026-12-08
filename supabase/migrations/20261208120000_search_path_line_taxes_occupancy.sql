-- Advisor function_search_path_mutable : ces deux fonctions, créées dans
-- 20260930120000_init.sql, n'avaient pas de search_path fixé.
-- Le corps reste celui d'origine (round, ceil). Le search_path vide ne change
-- ni les taxes TPS/TVQ ni les paliers de 15 min.

alter function public.line_taxes(int) set search_path = '';
alter function public.occupancy_minutes(int) set search_path = '';
