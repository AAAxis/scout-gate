create table services (
  id int generated always as identity primary key,
  name text not null,
  minutes int not null check (minutes between 15 and 240),
  price numeric(8, 2) not null check (price >= 0),
  active boolean not null default true
);
create table hours (
  weekday int primary key check (weekday between 0 and 6), -- 0 is Sunday
  opens time not null,
  closes time not null check (closes > opens)
);
create table bookings (
  id int generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  service_id int not null references services,
  during tstzrange not null,
  status text not null default 'booked' check (status in ('booked', 'cancelled')),
  created_at timestamptz not null default now(),
  -- Two people can never hold the same time, even if they press Book together.
  exclude using gist (during with &&) where (status = 'booked')
);
create index bookings_user_idx on bookings (user_id);
create index bookings_service_idx on bookings (service_id);
insert into services (name, minutes, price) values ('Haircut', 45, 120), ('Color', 90, 320), ('Blow dry', 30, 90);
insert into hours select d, '09:00', '19:00' from generate_series(0, 4) d;
insert into hours values (5, '09:00', '14:00');
