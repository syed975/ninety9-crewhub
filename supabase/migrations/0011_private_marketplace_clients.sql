-- 0011_private_marketplace_clients.sql — clients booked through Thumbtack, Craigslist and other
-- marketplaces are private: crew see the job type only (Team HUB, board, Slack).
-- The sync marks new ones as they come in; this catches the ones already imported.
-- Only ever sets private = true, never false. Safe to run twice.
update public.clients c set private = true
where not c.private
  and exists (select 1 from public.shoots s
              where s.client_id = c.id
                and s.title ~* '\((thumbtack|craigslist|gigsalad|yelp|nextdoor|bark)\M');
