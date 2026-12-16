-- Schema/seed for the pinned PostgREST live fixture.
-- Roles: web_anon (anonymous role PostgREST assumes) + authenticator.
CREATE ROLE web_anon NOLOGIN;
CREATE ROLE app_user NOLOGIN;
GRANT web_anon TO app_user;

CREATE TABLE public.users (
  id integer PRIMARY KEY,
  name text NOT NULL,
  age integer NOT NULL,
  dept text NOT NULL,
  nickname text
);
-- Quoted-name table: exercises identifier/path encoding against a live server.
CREATE TABLE public."Order Items" (
  "Item Id" integer PRIMARY KEY,
  label text NOT NULL
);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_read ON public.users FOR SELECT TO web_anon USING (true);
ALTER TABLE public."Order Items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_items_read ON public."Order Items" FOR SELECT TO web_anon USING (true);

GRANT SELECT ON public.users TO web_anon;
GRANT SELECT ON public."Order Items" TO web_anon;
GRANT USAGE ON SCHEMA public TO web_anon;

INSERT INTO public.users (id, name, age, dept, nickname) VALUES
  (1, 'Alice', 25, 'HR', NULL),
  (2, 'Bob', 30, 'IT', NULL),
  (3, 'Charlie', 35, 'HR', NULL),
  (4, 'David', 28, 'IT', NULL),
  (5, 'NoNick', 22, 'HR', NULL),
  (6, 'NullNick', 24, 'IT', NULL),
  (7, 'a,b(c)d"e', 40, 'IT', NULL),
  -- Logic-fragment escaping probes: embedded backslash, and backslash+quote.
  (8, 'back\slash,one', 41, 'HR', NULL),
  (9, 'both\AND"quote,', 42, 'HR', NULL),
  (10, 'plain', 43, 'IT', NULL);
INSERT INTO public."Order Items" ("Item Id", label) VALUES (1, 'widget'), (2, 'gadget');
