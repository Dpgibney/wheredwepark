// Replays what every app version sends against a throwaway copy of the database,
// to catch changes that would break phones that already have the app.
//
//   npm run check:releases
//       checks supabase/schema.sql as it is now
//   npm run check:releases -- supabase/change.sql
//       checks the last committed schema.sql with these scripts run on top, in
//       order: what the live database will be like after running them there
//
// Run it before applying any database change. It never contacts the live project:
// it starts its own Postgres and PostgREST (the server behind supabase.from() and
// supabase.rpc()), downloaded on first use.
//
// releases/ holds the requests of each version still in use. All versions share
// one database, so every version is tried as a vehicle's owner with every version
// as the guest.
//
// Not covered: sign-in, edge functions and sent notifications. Photo requests run
// as the same reads and writes on storage.objects, without the photo server.

import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PostgrestClient } from '@supabase/postgrest-js';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const here = import.meta.dirname;
const root = path.join(here, '../..');
const secret = randomBytes(32).toString('hex');

// ------------------------------------------------------------
// Servers
// ------------------------------------------------------------

const POSTGREST = {
  version: 'v16.8',
  file: 'postgrest-v16.8-linux-static-x86-64.tar.xz',
  sha256: 'b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac',
};

async function postgrestProgram() {
  const dir = path.join(here, 'node_modules/.cache', `postgrest-${POSTGREST.version}`);
  const program = path.join(dir, 'postgrest');
  if (existsSync(program)) return program;
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('Set up for 64-bit Linux only. Elsewhere, put the right file and its checksum in POSTGREST.');
  }

  const url = `https://github.com/PostgREST/postgrest/releases/download/${POSTGREST.version}/${POSTGREST.file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Couldn't download ${url}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== POSTGREST.sha256) {
    throw new Error(`${POSTGREST.file} doesn't match its checksum`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, POSTGREST.file), archive);
  execFileSync('tar', ['-xJf', POSTGREST.file], { cwd: dir });
  return program;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const dataDir = mkdtempSync(path.join(tmpdir(), 'release-check-'));
const postgres = new EmbeddedPostgres({
  databaseDir: dataDir,
  port: await freePort(),
  password: secret,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  postgresFlags: ['-c', 'fsync=off', '-c', 'unix_socket_directories='],
  onLog: () => {},
  onError: () => {},
});
const { port: dbPort } = postgres.options;
const db = new pg.Pool({ host: '127.0.0.1', port: dbPort, user: 'postgres', password: secret });
db.on('error', () => {}); // connections still closing when Postgres stops at the end
let api, apiUrl;

async function startApi() {
  const port = await freePort();
  apiUrl = `http://127.0.0.1:${port}`;
  api = spawn(await postgrestProgram(), {
    stdio: 'ignore',
    env: {
      PGRST_DB_URI: `postgres://authenticator:release-check@127.0.0.1:${dbPort}/postgres`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: secret,
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_SERVER_PORT: String(port),
    },
  });
  for (let tries = 0; tries < 100; tries++) {
    const ready = await fetch(apiUrl).then((response) => response.ok, () => false);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("PostgREST didn't start");
}

// ------------------------------------------------------------
// People and what they do
// ------------------------------------------------------------

class Broken extends Error {}

function tokenFor(id) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, role: 'authenticated' })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

// Stands in for the photo server, which reads and writes storage.objects as the
// signed-in person, under the same access rules.
function photoStorage(me) {
  async function run(sql, values) {
    const connection = await db.connect();
    try {
      await connection.query('begin');
      await connection.query(
        `select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ sub: me, role: 'authenticated' })]
      );
      const { rows } = await connection.query(sql, values);
      await connection.query('commit');
      return { data: rows };
    } catch (error) {
      await connection.query('rollback');
      return { error };
    } finally {
      connection.release();
    }
  }

  const from = (bucket) => ({
    upload: (name, _file, { upsert = false }) =>
      run(
        `insert into storage.objects (bucket_id, name, owner_id) values ($1, $2, $3)
         ${upsert ? 'on conflict (bucket_id, name) do update set owner_id = excluded.owner_id' : ''}`,
        [bucket, name, me]
      ),
    list: (folder) =>
      run(
        `select substr(name, length($2::text) + 2) as name from storage.objects
         where bucket_id = $1 and starts_with(name, $2::text || '/')`,
        [bucket, folder]
      ),
    remove: (names) =>
      run('delete from storage.objects where bucket_id = $1 and name = any ($2) returning name', [bucket, names]),
    createSignedUrl: async (name) => {
      const found = await run('select name from storage.objects where bucket_id = $1 and name = $2', [bucket, name]);
      return found.error || found.data.length ? found : { error: new Error('Photo not found') };
    },
  });
  return { from };
}

async function signUp(app, name) {
  const id = randomUUID();
  const email = `${id}@example.test`;
  try {
    await db.query(
      `insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, $2, 'x', $3)`,
      [id, email, { display_name: name }]
    );
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [id]);
  } catch (error) {
    throw new Broken(`every version: sign up\n    ${error.message}`);
  }
  const token = tokenFor(id);
  const rest = new PostgrestClient(apiUrl, { headers: { Authorization: `Bearer ${token}` } });
  const supabase = {
    from: (table) => rest.from(table),
    rpc: (...call) => rest.rpc(...call),
    storage: photoStorage(id),
  };
  return { app, id, name, email, token, supabase };
}

// One thing somebody does in their version of the app. `right` gets the answer and
// says whether it's what that version needs.
async function does(person, what, send, right = () => true) {
  const answer = await send(person.app, person.supabase);
  const problem = answer.error
    ? [answer.error.code, answer.error.message].filter(Boolean).join(' ')
    : !right(answer.data, answer) && `unexpected answer: ${JSON.stringify(answer.data)?.slice(0, 200)}`;
  if (problem) throw new Broken(`${person.app.version}: ${what}\n    ${problem}`);
  return answer.data;
}

const VAN = { name: 'Van', plate: 'ABC 123', emoji: '🚐' };

async function addVan(owner) {
  await does(owner, 'add a vehicle', (app, supabase) => app.addCar(supabase, owner.id, VAN));
  const [van] = await does(
    owner,
    'see it on the home screen',
    (app, supabase) => app.cars(supabase),
    (cars) => cars.length === 1 && cars[0].name === VAN.name
  );
  return van.id;
}

const giveAccess = (van, guest) =>
  db.query(`insert into car_shares (car_id, shared_with_user_id, status) values ($1, $2, 'accepted')`, [van, guest.id]);

const canSee = (cars, van) => cars.some((car) => car.id === van);

const flows = [
  async function vehicles(owner) {
    await does(
      owner,
      'count own vehicles, for the limit',
      (app, supabase) => app.countCars(supabase, owner.id),
      (_, { count }) => count === 0
    );
    const van = await addVan(owner);
    await does(owner, 'edit a vehicle', (app, supabase) =>
      app.editCar(supabase, van, { name: 'Bus', plate: null, emoji: '🚌' })
    );
    await does(
      owner,
      'open a vehicle',
      (app, supabase) => app.car(supabase, van),
      (car) => car.name === 'Bus' && car.license_plate === null && car.parking_locations === null
    );
    await does(owner, 'delete a vehicle', (app, supabase) => app.deleteCar(supabase, van));
    await does(
      owner,
      'see a deleted vehicle gone',
      (app, supabase) => app.cars(supabase),
      (cars) => cars.length === 0
    );
  },

  async function sharing(owner, guest) {
    const van = await addVan(owner);
    await does(owner, 'invite someone', (app, supabase) => app.invite(supabase, van, guest.email));
    await does(
      owner,
      'see the invite as pending',
      (app, supabase) => app.shares(supabase, van),
      (shares) => shares.length === 1 && shares[0].status === 'pending'
    );
    if (guest.app.pendingCarIds) {
      await does(
        guest,
        'tell invited vehicles from accepted ones',
        (app, supabase) => app.pendingCarIds(supabase, guest.id),
        (rows) => rows.length === 1 && rows[0].car_id === van
      );
    }
    const [invite] = await does(
      guest,
      'see an invite, with the vehicle and who sent it',
      (app, supabase) => app.invites(supabase, guest.id),
      (invites) =>
        invites.length === 1 &&
        invites[0].cars?.name === VAN.name &&
        invites[0].cars.profiles?.display_name === owner.name
    );
    await does(guest, 'accept an invite', (app, supabase) => app.acceptInvite(supabase, invite.id));
    await does(
      guest,
      'see the shared vehicle',
      (app, supabase) => app.cars(supabase),
      (cars) => canSee(cars, van)
    );
    await does(
      owner,
      'see who has access',
      (app, supabase) => app.shares(supabase, van),
      ([share]) => share.status === 'accepted' && share.profiles?.display_name === guest.name
    );
    await does(
      guest,
      'leave a shared vehicle',
      (app, supabase) => app.leave(supabase, guest.id, van),
      (_, { count }) => count === 1
    );
  },

  async function declining(owner, guest) {
    const van = await addVan(owner);
    await does(owner, 'invite someone', (app, supabase) => app.invite(supabase, van, guest.email));
    const { rows } = await db.query('select id from car_shares where car_id = $1', [van]);
    await does(guest, 'decline an invite', (app, supabase) => app.declineInvite(supabase, rows[0].id));
    await does(
      owner,
      'see a declined invite gone',
      (app, supabase) => app.shares(supabase, van),
      (shares) => shares.length === 0
    );
  },

  async function removing(owner, guest) {
    const van = await addVan(owner);
    await giveAccess(van, guest);
    const [share] = await does(owner, 'see who has access', (app, supabase) => app.shares(supabase, van));
    await does(owner, "remove someone's access", (app, supabase) => app.removeShare(supabase, van, share));
    await does(
      guest,
      'lose sight of a vehicle after being removed',
      (app, supabase) => app.cars(supabase),
      (cars) => !canSee(cars, van)
    );
  },

  async function parking(owner, guest) {
    const van = await addVan(owner);
    await giveAccess(van, guest);
    const seesSpot = (person, what, latitude, by, notes = null) =>
      does(
        person,
        what,
        (app, supabase) => app.car(supabase, van),
        ({ parking_locations: spot }) =>
          spot?.latitude === latitude && spot.profiles?.display_name === by && spot.notes === notes
      );

    await does(owner, 'save a first spot', (app, supabase) =>
      app.park(supabase, owner.id, van, { latitude: 1, longitude: 1 })
    );
    await seesSpot(guest, 'see the spot and who parked', 1, owner.name);
    await does(guest, 'move the spot', (app, supabase) =>
      app.park(supabase, guest.id, van, { latitude: 2, longitude: 2 })
    );
    await seesSpot(owner, 'see the spot and who parked', 2, guest.name);
    await does(owner, 'save a spot from the Siri shortcut', async (app) => {
      const response = await app.siriPark(apiUrl, owner.token, owner.id, van, { latitude: 3, longitude: 3 });
      return response.ok ? {} : { error: await response.json() };
    });
    await does(guest, 'write a note', (app, supabase) => app.saveNote(supabase, van, 'Level 2'));
    await seesSpot(owner, 'see the note', 3, owner.name, 'Level 2');
  },

  async function photos(owner, guest) {
    const van = await addVan(owner);
    await giveAccess(van, guest);
    await does(owner, 'save a first spot', (app, supabase) =>
      app.park(supabase, owner.id, van, { latitude: 1, longitude: 1 })
    );
    const seesPhoto = async (person) => {
      const car = await does(
        person,
        'open a vehicle with a photo',
        (app, supabase) => app.car(supabase, van),
        ({ parking_locations: spot }) => Boolean(spot.image_path)
      );
      const { image_path: photo } = car.parking_locations;
      await does(person, 'see the photo', (app, supabase) => app.photoLink(supabase, photo));
      return photo;
    };

    await does(owner, 'add a photo', (app, supabase) => app.addPhoto(supabase, van));
    await seesPhoto(guest);
    await does(guest, 'replace a photo', (app, supabase) => app.addPhoto(supabase, van));
    const photo = await seesPhoto(owner);
    await does(owner, 'remove a photo', (app, supabase) => app.removePhoto(supabase, van, photo));
    await does(
      guest,
      'open a vehicle without its photo',
      (app, supabase) => app.car(supabase, van),
      ({ parking_locations: spot }) => spot.image_path === null
    );
  },

  async function alerts(owner, guest) {
    if (!guest.app.setAlerts) return;
    const van = await addVan(owner);
    await giveAccess(van, guest);
    for (const on of [true, false]) {
      await does(guest, 'switch parking alerts', (app, supabase) => app.setAlerts(supabase, guest.id, van, on));
      await does(
        guest,
        'see the parking alerts switch',
        (app, supabase) => app.alerts(supabase, van),
        (row) => row?.notify_on_park === on
      );
    }
  },

  async function notifications(owner) {
    if (!owner.app.registerPush) return;
    const phone = `ExponentPushToken[${randomUUID()}]`;
    const phoneSecret = randomBytes(32).toString('hex');
    await does(
      owner,
      'allow notifications',
      (app, supabase) => app.registerPush(supabase, phone, 'ios', phoneSecret),
      (registered) => registered === true
    );
    await does(owner, 'stop notifications', (app, supabase) => app.unregisterPush(supabase, phone));
  },

  async function profile(owner) {
    const seesName = (name) =>
      does(
        owner,
        'see own name',
        (app, supabase) => app.myName(supabase, owner.id),
        (row) => row.display_name === name
      );
    await seesName(owner.name);
    await does(owner, 'change own name', (app, supabase) => app.rename(supabase, owner.id, 'Olivia'));
    await seesName('Olivia');
  },

  async function supportedVersion({ app }) {
    if (!app.minVersion) return;
    const signedOut = { app, supabase: new PostgrestClient(apiUrl) };
    for (const platform of ['ios', 'android']) {
      await does(
        signedOut,
        'check for required updates before sign-in',
        (_, supabase) => app.minVersion(supabase, platform),
        (row) => Number.isInteger(row?.min_build)
      );
    }
  },

  // The delete-account edge function removes the sign-in; the rest has to follow.
  async function deletingAccounts(owner, guest) {
    const van = await addVan(owner);
    await giveAccess(van, guest);
    await does(guest, 'move the spot', (app, supabase) =>
      app.park(supabase, guest.id, van, { latitude: 1, longitude: 1 })
    );
    const deleteAccount = async ({ id, app }) => {
      try {
        await db.query('delete from auth.users where id = $1', [id]);
      } catch (error) {
        throw new Broken(`${app.version}: delete own account\n    ${error.message}`);
      }
    };
    await deleteAccount(guest);
    await does(
      owner,
      'see a spot saved by someone who deleted their account',
      (app, supabase) => app.car(supabase, van),
      ({ parking_locations: spot }) => spot?.latitude === 1 && spot.profiles === null
    );
    await deleteAccount(owner);
  },
];

// ------------------------------------------------------------
// Does releases/next.mjs still match the app's code?
// ------------------------------------------------------------

// Reads by table and column list, writes by table and kind, functions by name.
function requestsIn(source) {
  const code = source.replace(/\s+/g, ' ');
  const tables = [...code.matchAll(/\.from\('([\w-]+)'\) ?\.(\w+)\(( ?'[^']*')?/g)].map(([, table, kind, columns]) =>
    [table, kind, columns?.trim()].filter(Boolean).join(' ')
  );
  const functions = [...code.matchAll(/\.rpc\( ?'(\w+)'/g)].map(([, name]) => `function ${name}`);
  return [...tables, ...functions];
}

function requestsNotReplayed() {
  const known = new Set(requestsIn(readFileSync(path.join(here, 'releases/next.mjs'), 'utf8')));
  return ['app', 'components', 'hooks', 'lib', 'modules'].flatMap((folder) =>
    readdirSync(path.join(root, folder), { recursive: true })
      .filter((file) => /\.tsx?$/.test(file))
      .flatMap((file) =>
        requestsIn(readFileSync(path.join(root, folder, file), 'utf8'))
          .filter((request) => !known.has(request))
          .map((request) => `${folder}/${file}: ${request}`)
      )
  );
}

// ------------------------------------------------------------
// Run
// ------------------------------------------------------------

const scripts = process.argv.slice(2);
const schema = scripts.length
  ? execFileSync('git', ['show', 'HEAD:supabase/schema.sql'], { cwd: root, encoding: 'utf8' })
  : readFileSync(path.join(root, 'supabase/schema.sql'), 'utf8');

try {
  await postgres.initialise();
  await postgres.start();

  const load = (name, sql) =>
    db.query(sql).catch((error) => {
      throw new Broken(`${name} doesn't run\n    ${error.message}`);
    });
  await load('platform.sql', readFileSync(path.join(here, 'platform.sql'), 'utf8'));
  await load('schema.sql', schema.replace('create extension if not exists pg_cron;', ''));
  for (const script of scripts) {
    await load(script, readFileSync(path.resolve(process.env.INIT_CWD ?? '.', script), 'utf8'));
  }
  await startApi();

  const versions = await Promise.all(
    readdirSync(path.join(here, 'releases')).sort().map((file) => import(`./releases/${file}`))
  );
  const problems = new Set();
  await Promise.all(
    versions.flatMap((ownerApp) =>
      versions.flatMap((guestApp) =>
        flows.map(async (flow) => {
          try {
            await flow(await signUp(ownerApp, 'Olive'), await signUp(guestApp, 'Gus'));
          } catch (error) {
            if (!(error instanceof Broken)) throw error;
            problems.add(error.message);
          }
        })
      )
    )
  );
  for (const request of requestsNotReplayed()) {
    problems.add(`the app sends something this check doesn't replay; add it to releases/next.mjs\n    ${request}`);
  }

  const database = scripts.length ? `last committed schema.sql + ${scripts.join(', ')}` : 'supabase/schema.sql';
  console.log(`Database: ${database}\nVersions: ${versions.map((app) => app.version).join(', ')}\n`);
  if (problems.size === 0) {
    console.log('Every version works.');
  } else {
    console.log([...problems].sort().map((problem) => `BROKEN  ${problem}`).join('\n'));
    process.exitCode = 1;
  }
} catch (error) {
  if (!(error instanceof Broken)) throw error;
  console.log(`BROKEN  ${error.message}`);
  process.exitCode = 1;
} finally {
  api?.kill();
  await db.end();
  await postgres.stop();
  rmSync(dataDir, { recursive: true, force: true });
}
