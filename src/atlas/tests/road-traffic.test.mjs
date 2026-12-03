import test from 'node:test';
import assert from 'node:assert/strict';
import { clipTrafficPaths, trafficColor, trafficValue, TRAFFIC_ROADS } from '../lib/road-traffic.ts';
import { parseRoadTraffic, loadRoadTraffic, roadTrafficUrl, trafficLayers, keepArchivedTrafficYears } from '../lib/road-traffic-source.ts';

test('traffic colours use consistent volume classes; missing counts are never zero or green', () => {
  assert.equal(trafficColor(0),'#15803d');
  assert.equal(trafficColor(2499),'#15803d');
  assert.equal(trafficColor(2500),'#65a30d');
  assert.equal(trafficColor(5000),'#d97706');
  assert.equal(trafficColor(10000),'#ea580c');
  assert.equal(trafficColor(20000),'#b91c1c');
  for (const v of [null,-1,NaN,Infinity]) assert.equal(trafficColor(v),'#64748b');
  assert.match(trafficValue(null),/non disponible/);
  assert.match(trafficValue(0),/^0 véhicules/);
  assert.deepEqual(TRAFFIC_ROADS,['A40','D1205','D909','D1212','D13','D39','D902','D339','N205']);
});
const bounds = {west:0,east:2,south:0,north:2};
test('clips crossing road geometry even if both endpoints lie outside the atlas', () => {
  assert.deepEqual(clipTrafficPaths([[[1,-1],[1,3]]],bounds),[[[1,0],[1,2]]]);
  assert.deepEqual(clipTrafficPaths([[[-1,1],[3,1]]],bounds),[[[0,1],[2,1]]]);
  assert.deepEqual(clipTrafficPaths([[[3,-1],[3,3]]],bounds),[]);
  assert.deepEqual(clipTrafficPaths([[[1,1],[1,1]]],bounds),[]);
});
test('clipping never joins different roads or disconnected visits to the map bounds', () => {
  const paths = clipTrafficPaths([[[1,1],[1,3],[3,3],[3,1],[1,1]],[[0.5,0.5],[1,0.5]]],bounds);
  assert.deepEqual(paths,[[[1,1],[1,2]],[[2,1],[1,1]],[[0.5,0.5],[1,0.5]]]);
});

// Fixtures follow the verified QGIS GeoJSON export: longitude, latitude; integer
// counts with 0 as the no-count sentinel; heavy vehicles in a separate layer.
const SERVOZ = [[6.762,45.93],[6.764,45.932]], CHAMONIX = [[6.87,45.924],[6.872,45.925]];
const feature = ({road='A40',type='CAP',point='9',tmja=29931,prior=29492,coords=[[6.648,45.914],[6.649,45.915]],extra={}}={}) =>
  ({type:'Feature',id:`all.${road}${point}`,geometry:{type:'MultiLineString',coordinates:[coords]},properties:{N_ROUTE:road,T_COMPT:type,N_COMPT:point,TMJA_23:30000,TMJA_24:prior,TMJA_25:tmja,EVO_MOY_V2:'NC',...extra}});
const heavyOf = (f,counts={TMJA_PL_24:1940,TMJA_PL_25:1970}) => ({...f,id:f.id.replace('all','pl'),properties:{N_ROUTE:f.properties.N_ROUTE,T_COMPT:f.properties.T_COMPT,N_COMPT:f.properties.N_COMPT,...counts}});
const collection = (...features) => JSON.stringify({type:'FeatureCollection',features});
const parse = (features,heavy=features.map(f=>heavyOf(f)),year=2026) => parseRoadTraffic(collection(...features),collection(...heavy),year);

test('GeoJSON import keeps annual counts, Leaflet latitude/longitude order, exact road selection and catalogue-style IDs', () => {
  const data=parse([feature(),feature({road:'D909A'}),feature({road:'D13',type:'CDP',point:'11',tmja:1662})]);
  assert.equal(data.year,2025);
  assert.equal(data.segments.length,2);
  const [a40]=data.segments;
  assert.equal(a40.vehicles,29931);
  assert.equal(a40.sourceId,'CAP9');
  assert.equal(a40.name,'Point de comptage 9');
  assert.equal(a40.countingType,'CAP');
  assert.deepEqual(a40.paths,[[[45.914,6.648],[45.915,6.649]]]);
  assert.equal(a40.heavyVehiclesPercent,6.6);
  assert.equal(data.segments[1].sourceId,'CDP11');
});
test('D339 and N205 are included without adding neighbouring routes or out-of-territory sections', () => {
  const data=parse([
    feature({road:'D339',type:'CDP',point:'131',tmja:11310}),
    feature({road:'N205',type:'CNP',point:'1',tmja:18783}),
    feature({road:'N205',type:'CNP',point:'2',coords:SERVOZ}),
    feature({road:'D1506',type:'CDP',point:'4'}),
    feature({road:'D339A',type:'CDP',point:'5'}),
    feature({road:null,type:'TSC',point:null}),
  ]);
  assert.deepEqual(data.segments.map(s=>[s.road,s.sourceId,s.vehicles]),[['D339','CDP131',11310],['N205','CNP1',18783]]);
});
test('latest common year never borrows older counts or counts for a different vehicle category', () => {
  for (const tmja of [0,-99,null,'','NC','NaN','Infinity']) {
    const data=parse([feature({tmja}),feature({road:'D13',type:'CDP',point:'11'})]);
    assert.equal(data.year,2025);
    assert.equal(data.segments[0].vehicles,null);
    assert.equal(data.segments[0].heavyVehiclesPercent,null);
  }
  const next=[feature({extra:{TMJA_26:31000}}),feature({road:'D13',type:'CDP',point:'11',extra:{TMJA_26:0}})];
  assert.deepEqual(parse(next,undefined,2027).segments.map(s=>[s.year,s.vehicles]),[[2026,31000],[2026,null]]);
  assert.equal(parse(next,undefined,2026).year,2025,'the current, incomplete year is never the counting year');
});
test('a year column holding only sentinels is not the counting year', () => {
  const data=parse([feature({tmja:0}),feature({road:'D13',type:'CDP',point:'11',tmja:-99})]);
  assert.equal(data.year,2024);
  assert.deepEqual(data.segments.map(s=>s.vehicles),[29492,29492]);
  assert.throws(()=>parse([feature({tmja:0,prior:0,extra:{TMJA_23:0}})]),/Année/);
});
test('unidentified sections get stable distinct IDs and out-of-area lines are excluded', () => {
  const a=feature({type:'TSC',point:null}),b=feature({type:'CDPSUP',point:null,coords:[[6.62,45.935],[6.63,45.936]]});
  const data=parse([a,b,feature({point:'12',coords:[[7,47],[8,48]]})]);
  assert.equal(data.segments.length,2);
  assert.notEqual(data.segments[0].id,data.segments[1].id);
  assert.equal(data.segments[0].id,parse([b,a]).segments[1].id);
  assert.equal(data.segments[0].sourceId,null);
  assert.equal(data.segments[0].name,'Tronçon sans point de comptage');
  // Segment IDs match the catalogue import: road, source ID and a hash of the unclipped geometry.
  assert.match(parse([feature()]).segments[0].id,/^A40-CAP9-[0-9a-f]{16}$/);
});
test('roads in Servoz and Chamonix are excluded even inside the provider query rectangle', () => {
  const data=parse([feature(),feature({point:'10',coords:SERVOZ}),feature({point:'11',coords:CHAMONIX})]);
  assert.deepEqual(data.segments.map(s=>s.sourceId),['CAP9']);
});
test('heavy-vehicle shares come only from the same counting point and geometry', () => {
  const pct=(heavy,f=feature())=>parse([f],[heavy]).segments[0].heavyVehiclesPercent;
  assert.equal(pct(heavyOf(feature())),6.6);
  assert.equal(pct(heavyOf(feature(),{})),null,'no heavy-vehicle column');
  assert.equal(pct(heavyOf(feature(),{TMJA_PL_25:0})),null,'0 is the no-count sentinel');
  assert.equal(pct(heavyOf(feature(),{TMJA_PL_25:30000})),null,'more heavy vehicles than vehicles');
  assert.equal(pct(heavyOf(feature({point:'10'}))),null,'another counting point');
  assert.equal(pct(heavyOf(feature({coords:[[6.62,45.935],[6.63,45.936]]}))),null,'same point, other section');
  assert.equal(pct(heavyOf(feature(),{TMJA_PL_25:1970}),feature({tmja:0})),null,'no vehicle count');
  const twice=parse([feature()],[heavyOf(feature()),heavyOf(feature(),{TMJA_PL_25:900})]);
  assert.equal(twice.segments[0].heavyVehiclesPercent,null,'ambiguous heavy-vehicle features');
});
test('history lists every published year up to the counting year with the same rules', () => {
  const [segment]=parse([feature({extra:{TMJA_20:27000,TMJA_26:0}})],[heavyOf(feature(),{TMJA_PL_24:1940,TMJA_PL_25:1970,TMJA_PL_23:0})]).segments;
  assert.deepEqual(segment.history,[
    {year:2025,vehicles:29931,heavyVehiclesPercent:6.6},
    {year:2024,vehicles:29492,heavyVehiclesPercent:6.6},
    {year:2023,vehicles:30000,heavyVehiclesPercent:null},
    {year:2020,vehicles:27000,heavyVehiclesPercent:null},
  ]);
});
test('archived years survive only for the same section, never over the current edition', () => {
  const current={...parse([feature(),feature({point:'10',coords:[[6.62,45.935],[6.63,45.936]]})]),fetchedAt:'2026-12-03T00:00:00.000Z'};
  const [a40,other]=current.segments;
  const previous={year:2024,fetchedAt:'2026-10-23T00:00:00.000Z',segments:[
    {...a40,history:[{year:2024,vehicles:1,heavyVehiclesPercent:1},{year:2014,vehicles:25000,heavyVehiclesPercent:7.12},{year:2009,vehicles:24000,heavyVehiclesPercent:0},{year:1998,vehicles:null,heavyVehiclesPercent:null}]},
    {...other,id:'A40-CAP10-elsewhere',history:[{year:2014,vehicles:9,heavyVehiclesPercent:9}]},
  ]};
  const merged=keepArchivedTrafficYears(current,previous);
  assert.deepEqual(merged.segments[0].history.map(h=>[h.year,h.vehicles,h.heavyVehiclesPercent]),[
    [2025,29931,6.6],[2024,29492,6.6],[2023,30000,null],[2014,25000,7.12],[2009,24000,null],[1998,null,null],
  ]);
  assert.deepEqual(merged.segments[1].history.map(h=>h.year),[2025,2024,2023],'a changed geometry is another section');
  assert.equal(merged.year,2025);
  assert.deepEqual(current.segments[0].history.map(h=>h.year),[2025,2024,2023],'input left unchanged');
  const failed={segments:[],year:null,fetchedAt:null,error:'Indisponible'};
  assert.equal(keepArchivedTrafficYears(failed,previous),failed);
  assert.equal(keepArchivedTrafficYears(current,null),current);
});
test('changed CRS, axes, geometry, duplicate and truncated exports fail closed', () => {
  const good=collection(heavyOf(feature()));
  for (const json of [
    JSON.stringify({type:'FeatureCollection',crs:{type:'name',properties:{name:'urn:ogc:def:crs:EPSG::2154'}},features:[feature()]}),
    collection(feature({coords:[[45.914,6.648],[45.915,6.649]]})),
    collection(feature({coords:[[6.648,45.914,1200],[6.649,45.915,1200]]})),
    collection(feature({coords:[[6.648,45.914]]})),
    collection(feature({coords:[[6.648,'45.914'],[6.649,45.915]]})),
    collection({...feature(),geometry:{type:'Point',coordinates:[6.648,45.914]}}),
    collection({...feature(),geometry:null}),
    collection(feature()).slice(0,-10), collection(feature(),feature()), collection(),
    JSON.stringify({type:'Feature',features:[feature()]}),
    '<ServiceExceptionReport>Unavailable</ServiceExceptionReport>',
  ]) assert.throws(()=>parseRoadTraffic(json,good,2026));
  assert.throws(()=>parseRoadTraffic(collection(feature()),'not json',2026));
  assert.throws(()=>parseRoadTraffic(collection(feature()),collection(),2026),'an empty heavy-vehicle layer is an incomplete export');
  assert.throws(()=>parseRoadTraffic(collection(...Array.from({length:1000},(_,i)=>feature({point:String(i)}))),good,2026));
  assert.throws(()=>parse([feature({road:'D1506'})]),/Aucune/);
});
const capabilities = (...names) => `<WFS_Capabilities version="1.1.0"><FeatureTypeList>${names.map(n=>`<FeatureType><Name>${n}</Name></FeatureType>`).join('')}</FeatureTypeList></WFS_Capabilities>`;
test('layer discovery picks the latest edition published for both vehicle categories', () => {
  const names=['De_partememt','Evolution_2019-2025-_trafic_tous_ve_hicules','Points_de_comptage','Trafic_poids_lourds_2025','Trafic_tous_ve_hicules_2025','Trafic_tous_vehicules_2026','Trafic_poids_lourds_2024','Trafic_tous_ve_hicules_2024'];
  assert.deepEqual(trafficLayers(capabilities(...names),2027),{edition:2025,all:'Trafic_tous_ve_hicules_2025',heavy:'Trafic_poids_lourds_2025'});
  assert.deepEqual(trafficLayers(capabilities(...names,'Trafic_poids_lourds_2026'),2027),{edition:2026,all:'Trafic_tous_vehicules_2026',heavy:'Trafic_poids_lourds_2026'});
  assert.equal(trafficLayers(capabilities(...names),2025).edition,2024,'an edition for the current year is not complete');
  assert.throws(()=>trafficLayers(capabilities('Trafic_tous_ve_hicules_2025'),2026),/introuvable/);
  assert.throws(()=>trafficLayers('<ServiceExceptionReport/>',2026),/Capacités/);
});
test('loader discovers the edition, requests bounded GeoJSON layers and returns an explicit error on provider failure', async () => {
  const caps=new URL(roadTrafficUrl());
  assert.equal(caps.searchParams.get('REQUEST'),'GetCapabilities');
  const url=new URL(roadTrafficUrl('Trafic_tous_ve_hicules_2025'));
  assert.equal(url.searchParams.get('VERSION'),'1.1.0');
  assert.equal(url.searchParams.get('TYPENAME'),'Trafic_tous_ve_hicules_2025');
  assert.equal(url.searchParams.get('BBOX'),'45.7,6.45,46.1,7.1,urn:ogc:def:crs:EPSG::4326');
  assert.equal(url.searchParams.get('OUTPUTFORMAT'),'application/json');
  assert.equal(url.searchParams.get('MAXFEATURES'),'1000');
  const layers=capabilities('Trafic_tous_ve_hicules_2025','Trafic_poids_lourds_2025');
  const requested=[];
  const provider=(overrides={})=>async(input)=>{
    const u=new URL(input), name=u.searchParams.get('TYPENAME') ?? 'capabilities';
    requested.push(name);
    if (name in overrides) return overrides[name];
    return new Response(name==='capabilities'?layers:name.startsWith('Trafic_tous')?collection(feature()):collection(heavyOf(feature())));
  };
  const good=await loadRoadTraffic(provider());
  assert.deepEqual(requested.sort(),['Trafic_poids_lourds_2025','Trafic_tous_ve_hicules_2025','capabilities']);
  assert.equal(good.segments.length,1);
  assert.equal(good.segments[0].heavyVehiclesPercent,6.6);
  assert.ok(good.fetchedAt);
  for (const failure of [{capabilities:new Response('Unavailable',{status:503})},{Trafic_poids_lourds_2025:new Response('Unavailable',{status:503})},{capabilities:new Response(capabilities('Points_de_comptage'))}]) {
    const bad=await loadRoadTraffic(provider(failure));
    assert.deepEqual(bad.segments,[]);
    assert.equal(bad.fetchedAt,null);
    assert.ok(bad.error);
  }
});
