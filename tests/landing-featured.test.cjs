const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');

const migration=fs.readFileSync(
  path.join(__dirname,'../supabase/migrations/202612020003_landing_featured_rankings.sql'),
  'utf8'
);
const projectImagesMigration=fs.readFileSync(
  path.join(__dirname,'../supabase/migrations/202611280003_landing_featured_project_images.sql'),
  'utf8'
);
const developerProfilesMigration=fs.readFileSync(
  path.join(__dirname,'../supabase/migrations/202612110001_landing_developer_profiles_only.sql'),
  'utf8'
);
const developerWorkspacesMigration=fs.readFileSync(
  path.join(__dirname,'../supabase/migrations/202612110002_landing_include_developer_workspaces.sql'),
  'utf8'
);

test('Landing feature queries return only the most viewed projects and most favorited developers',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create function public.has_account_workspace(requested_role text) returns boolean
        language sql stable as $$ select current_setting('app.workspace', true) = requested_role $$;
      create table public.projects(
        id text primary key,title text,project_type text,category text,price text,cover_image text,data jsonb,
        created_at timestamptz,updated_at timestamptz,project_kind text,status text
      );
      create table public.project_views(project_id text);
      create table public.favorites(user_id uuid,item_type text,item_id text,workspace_role text);
      create table public.directory_people(
        id uuid,display_name text,account_role text,profile_data jsonb,published_portfolio_count bigint
      );
    `);
    await db.exec(migration);
    await db.exec(projectImagesMigration);
    await db.exec(`
      insert into public.projects values
        ('p1','Project 1','Website','Web','Rp 1','','{}',now(),now(),'portfolio','published'),
        ('p2','Project 2','Web App','App','Rp 2','https://yxwktllqbmhustmhdaqi.supabase.co/storage/v1/object/public/project-media/dev/p2/cover.png','{}',now(),now(),'portfolio','published'),
        ('p3','Project 3','Desktop App','Desktop','Rp 3','','{}',now(),now(),'portfolio','published'),
        ('p4','Project 4','Website','Web','Rp 4','','{}',now(),now(),'portfolio','published'),
        ('p5','Project 5','Website','Web','Rp 5','','{}',now(),now(),'portfolio','published'),
        ('hidden','Hidden','Website','Web','Rp 6','','{}',now(),now(),'portfolio','draft');
      insert into public.project_views(project_id) values
        ('p1'),('p1'),('p1'),('p2'),('p2'),('p2'),('p2'),('p2'),
        ('p3'),('p3'),('p4');
      insert into public.directory_people values
        ('11111111-1111-4111-8111-111111111111','Developer 1','dev','{}',1),
        ('22222222-2222-4222-8222-222222222222','Developer 2','dev','{}',2),
        ('33333333-3333-4333-8333-333333333333','Developer 3','dev','{}',3),
        ('44444444-4444-4444-8444-444444444444','Developer 4','dev','{}',4),
        ('55555555-5555-4555-8555-555555555555','Developer 5','dev','{}',5),
        ('66666666-6666-4666-8666-666666666666','Client','client','{}',0);
      insert into public.favorites values
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','developer','11111111-1111-4111-8111-111111111111','client'),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','developer','22222222-2222-4222-8222-222222222222','client'),
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','developer','22222222-2222-4222-8222-222222222222','client'),
        ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','developer','33333333-3333-4333-8333-333333333333','client'),
        ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','developer','33333333-3333-4333-8333-333333333333','client'),
        ('ffffffff-ffff-4fff-8fff-ffffffffffff','developer','33333333-3333-4333-8333-333333333333','client'),
        ('99999999-9999-4999-8999-999999999999','developer','44444444-4444-4444-8444-444444444444','dev');
    `);

    const projects=(await db.query(
      'select id,views,cover_image from public.get_landing_featured_projects()'
    )).rows;
    assert.deepEqual(projects.map(row=>[row.id,Number(row.views)]),
      [['p2',5],['p1',3],['p3',2],['p4',1]]);
    assert.equal(projects[0].cover_image,
      'https://yxwktllqbmhustmhdaqi.supabase.co/storage/v1/object/public/project-media/dev/p2/cover.png');

    await assert.rejects(db.query('select * from public.get_landing_featured_developers()'),
      /Authentication is required/);
    await db.exec(`
      select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
      select set_config('app.workspace','client',false);
    `);
    const developers=(await db.query(
      'select id,favorite_count from public.get_landing_featured_developers()'
    )).rows;
    assert.deepEqual(developers.map(row=>[row.id,Number(row.favorite_count)]),[
      ['33333333-3333-4333-8333-333333333333',3],
      ['22222222-2222-4222-8222-222222222222',2],
      ['11111111-1111-4111-8111-111111111111',1],
      ['44444444-4444-4444-8444-444444444444',0]
    ]);

    await db.exec("select set_config('app.workspace','dev',false)");
    await assert.rejects(db.query('select * from public.get_landing_featured_developers()'),
      /Client workspace access is required/);
  }finally{
    await db.close();
  }
});

test('Landing projects hide category filters and safely wrap long card text',()=>{
  const landing=fs.readFileSync(path.join(__dirname,'../devmatch-landing.html'),'utf8');
  const script=fs.readFileSync(path.join(__dirname,'../assets/js/landing.js'),'utf8');
  const styles=fs.readFileSync(path.join(__dirname,'../assets/css/landing.css'),'utf8');

  assert.doesNotMatch(landing,/id="chips"/);
  assert.match(landing,/<h2>Meet developers trust<\/h2>/);
  assert.doesNotMatch(landing,/<h2>Top 4 developers clients trust<\/h2>/);
  assert.match(landing,/<h2>Two sides\. <span class="flow-title-second">One simple flow\.<\/span><\/h2>/);
  assert.match(landing,/<span class="badge"><svg class="client-mode-icon"[^>]*>[\s\S]*?<\/svg> Client Mode<\/span>/);
  assert.match(landing,/href="devmatch-auth\.html\?mode=register&amp;role=client"><svg class="client-mode-icon"[^>]*>[\s\S]*?<\/svg> I need a developer<\/a>/);
  assert.match(landing,/<div class="final-actions">/);
  assert.match(script,/rpc\('get_landing_featured_projects'\)/);
  assert.match(script,/rpc\('get_landing_featured_developers'\)/);
  assert.doesNotMatch(script,/Sign in to browse developer profiles/);
  assert.match(script,/person\.views_count/);
  assert.match(script,/person\.favorite_count/);
  assert.match(script,/person\.rating_count/);
  assert.match(script,/<small>Projects<\/small>/);
  assert.match(styles,/\.tags \.t\{[^}]*max-width:100%/);
  assert.match(script,/row\.cover_image/);
  assert.match(script,/class="landing-project-image"/);
  assert.match(styles,/grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(styles,/\.wrap\{max-width:1200px;margin:0 auto;padding:0 24px\}/);
  assert.doesNotMatch(styles,/#developers \.wrap\{max-width:/);
  assert.match(styles,/#devGrid\{align-items:stretch\}/);
  assert.match(styles,/\.dh \.av\{width:52px;height:52px;font-size:20px\}/);
  assert.match(styles,/\.dh>div>span\{[^}]*display:flex/);
  assert.match(styles,/\.bcard \.badge \.client-mode-icon\{width:1em;height:1em;flex:none\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{\.bcard li\{font-size:15px\}\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{#join\{padding:32px 0\}#join \.final\{padding:24px;gap:16px;flex-direction:column;align-items:stretch\}\.final-actions\{width:100%;gap:8px;flex-wrap:nowrap\}\.final-actions \.btn\{[^}]*font-size:12px\}\.final-actions \.btn svg\{width:14px;height:14px\}\}/);
  assert.match(styles,/@media\(orientation: portrait\) and \(max-width:360px\)\{#join \.final\{padding:20px 12px\}\.final-actions\{gap:6px\}\.final-actions \.btn\{font-size:11px;padding:10px 3px;gap:3px\}\.final-actions \.btn svg\{width:12px;height:12px\}\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{\.stats\{flex-direction:row\}\.stats div\{padding:12px 4px;min-width:0;text-align:center\}\.stats div:last-child\{flex-grow:1\.3\}\.stats div\+div\{border-left:1px solid var\(--line\);border-top:0\}\.stats b\{font-size:clamp\(11px,3\.4vw,13\.5px\)\}\.stats span\{text-align:center;white-space:nowrap;font-size:clamp\(7\.5px,2\.3vw,9px\)\}\}/);
  assert.match(styles,/footer \.wrap\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\);gap:24px 12px\}/);
  assert.match(styles,/footer \.wrap>div:first-child\{grid-column:1\/-1;text-align:center\}/);
  assert.match(styles,/footer \.wrap>div:first-child \.logo\{justify-content:center\}/);
  assert.match(styles,/footer \.wrap>div:first-child p\{margin-top:0;margin-left:auto;margin-right:auto;text-align:center\}/);
  assert.match(styles,/footer \.wrap>div:nth-child\(n\+2\):not\(\.copy\)\{padding-left:0;text-align:center\}/);
  assert.match(styles,/\.copy\{text-align:center\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{#how \.head h2 \.flow-title-second\{display:block\}\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{\.hero\{padding-bottom:24px\}#how\{padding-top:8px\}\.stats div\{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px\}\.stats b\{line-height:1\.2\}\.stats span\{line-height:1\.1\}\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{section\{padding-top:36px\}\}/);
  assert.match(styles,/@media\(orientation: portrait\)\{section\.dark\{padding-bottom:24px\}#join\{padding-top:16px\}\}/);
  assert.match(styles,/\.acts \.btn[^}]*white-space:nowrap/);
  assert.match(styles,/\.pbody h3[^}]*overflow-wrap:anywhere/);
  assert.match(styles,/\.pbody p[^}]*overflow-wrap:anywhere/);
});

test('Public landing developers rank by rating, then views and client favorites',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon;
      create role authenticated;
      create table public.profiles(
        id uuid primary key,account_role text,display_name text,profile_data jsonb,onboarding_complete boolean
      );
      create table public.account_workspaces(
        user_id uuid,role text,display_name text,profile_data jsonb,onboarding_complete boolean
      );
      create table public.projects(
        id text primary key,owner_id uuid,project_kind text,status text
      );
      create table public.project_views(project_id text);
      create table public.favorites(user_id uuid,item_type text,item_id text,workspace_role text);
      create table public.agreement_rating_aggregates(
        user_id uuid,profile_role text,review_count integer,overall_score_units bigint
      );
      create function public.get_public_review_aggregates(p_user_ids uuid[],p_profile_role text)
        returns table(
          user_id uuid,profile_role text,review_count integer,overall_rating numeric,adjusted_rating numeric,
          quality_of_work numeric,communication numeric,meeting_deadline numeric,
          clarity_of_brief numeric,responsiveness numeric,respecting_scope numeric
        )
        language sql stable security definer as $$
          select a.user_id,a.profile_role,a.review_count,
            a.overall_score_units::numeric/(3*a.review_count),null::numeric,
            null::numeric,null::numeric,null::numeric,null::numeric,null::numeric,null::numeric
          from public.agreement_rating_aggregates a
          where a.user_id=any(coalesce(p_user_ids,'{}'::uuid[]))
            and a.profile_role=p_profile_role and a.review_count>0
        $$;
    `);
    await db.exec(fs.readFileSync(
      path.join(__dirname,'../supabase/migrations/202612100001_landing_public_top_developers.sql'),
      'utf8'
    ));
    await db.exec(developerProfilesMigration);
    await db.exec(developerWorkspacesMigration);
    await db.exec(`
      insert into public.profiles values
        ('11111111-1111-4111-8111-111111111111','dev','Views leader','{"city":"Jakarta","whatsapp":"private"}',true),
        ('22222222-2222-4222-8222-222222222222','dev','Favorite tie-break','{}',true),
        ('33333333-3333-4333-8333-333333333333','dev','Views tie-break','{}',true),
        ('44444444-4444-4444-8444-444444444444','dev','Lower rating','{}',true),
        ('55555555-5555-4555-8555-555555555555','dev','No rating','{}',true),
        ('66666666-6666-4666-8666-666666666666','client','Client profile','{"city":"Client city"}',true),
        ('77777777-7777-4777-8777-777777777777','client','Client-only profile','{}',true);
      insert into public.account_workspaces values
        ('66666666-6666-4666-8666-666666666666','dev','Developer workspace profile','{"city":"Developer city","whatsapp":"private"}',true);
      insert into public.projects values
        ('p1','11111111-1111-4111-8111-111111111111','portfolio','published'),
        ('p2','22222222-2222-4222-8222-222222222222','portfolio','published'),
        ('p3','33333333-3333-4333-8333-333333333333','portfolio','published'),
        ('p4','44444444-4444-4444-8444-444444444444','portfolio','published'),
        ('p5','55555555-5555-4555-8555-555555555555','portfolio','published'),
        ('p6','66666666-6666-4666-8666-666666666666','portfolio','published'),
        ('p7','77777777-7777-4777-8777-777777777777','portfolio','published'),
        ('draft','55555555-5555-4555-8555-555555555555','portfolio','draft');
      insert into public.project_views
        select 'p1' from generate_series(1,10)
        union all select 'p2' from generate_series(1,10)
        union all select 'p3' from generate_series(1,20)
        union all select 'p4' from generate_series(1,100)
        union all select 'p5' from generate_series(1,1000)
        union all select 'p6' from generate_series(1,2000)
        union all select 'p7' from generate_series(1,3000)
        union all select 'draft' from generate_series(1,2000);
      insert into public.favorites values
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','developer','11111111-1111-4111-8111-111111111111','client'),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','developer','22222222-2222-4222-8222-222222222222','client'),
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','developer','22222222-2222-4222-8222-222222222222','client'),
        ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','developer','22222222-2222-4222-8222-222222222222','client'),
        ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','developer','33333333-3333-4333-8333-333333333333','client'),
        ('ffffffff-ffff-4fff-8fff-ffffffffffff','developer','33333333-3333-4333-8333-333333333333','client'),
        ('99999999-9999-4999-8999-999999999999','developer','44444444-4444-4444-8444-444444444444','client'),
        ('88888888-8888-4888-8888-888888888888','developer','55555555-5555-4555-8555-555555555555','client'),
        ('77777777-7777-4777-8777-777777777777','developer','55555555-5555-4555-8555-555555555555','client');
      insert into public.agreement_rating_aggregates values
        ('11111111-1111-4111-8111-111111111111','developer',5,72),
        ('22222222-2222-4222-8222-222222222222','developer',5,72),
        ('33333333-3333-4333-8333-333333333333','developer',10,144),
        ('44444444-4444-4444-8444-444444444444','developer',10,141),
        ('66666666-6666-4666-8666-666666666666','developer',1,15),
        ('77777777-7777-4777-8777-777777777777','developer',1,15);
    `);

    await db.exec('set role anon');
    const developers=(await db.query(`
      select id,views_count,favorite_count,rating,rating_count,profile_data
      from public.get_landing_featured_developers()
    `)).rows;
    await db.exec('reset role');
    assert.deepEqual(developers.map(person=>[
      person.id,Number(person.views_count),Number(person.favorite_count),Number(person.rating)
    ]),[
      ['66666666-6666-4666-8666-666666666666',2000,0,5],
      ['33333333-3333-4333-8333-333333333333',20,2,4.8],
      ['22222222-2222-4222-8222-222222222222',10,3,4.8],
      ['11111111-1111-4111-8111-111111111111',10,1,4.8]
    ]);
    assert.equal(developers.length,4);
    assert.equal(developers.some(person=>person.id==='77777777-7777-4777-8777-777777777777'),false);
    const workspaceProfile=developers.find(person=>person.id==='66666666-6666-4666-8666-666666666666').profile_data;
    assert.equal(workspaceProfile.city,'Developer city');
    assert.equal(workspaceProfile.whatsapp,undefined);
    const publicProfile=developers.find(person=>person.id==='11111111-1111-4111-8111-111111111111').profile_data;
    assert.equal(publicProfile.city,'Jakarta');
    assert.equal(publicProfile.whatsapp,undefined);
  }finally{
    await db.close();
  }
});
