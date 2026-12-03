export const ATMO_RIGHTS = {
  license: { id: "ODbL-1.0", url: "https://opendatacommons.org/licenses/odbl/1-0/" },
  attribution: "Source ATMO Auvergne - Rhône-Alpes : Mesure de la pollution atmosphérique sur la région Auvergne - Rhône-Alpes",
  metadata: [
    "https://ids.craig.fr/geocat/srv/api/records/4e9c6cda-450c-4e19-a9ff-97095002df5d/formatters/xml",
    "https://ids.craig.fr/geocat/srv/api/records/1b30ec84-e656-466b-96a2-2c0161f3a4b8/formatters/xml",
  ],
  transformations: "Extrait local CCPMB normalisé par l’Institut écocitoyen. Base dérivée publiée sous ODbL 1.0. Dates, unités et statuts de validation conservés. Les mesures peuvent être corrigées ou invalidées ultérieurement par Atmo.",
};
export const GEORISQUES_RIGHTS = {
  license: { id: "etalab-2.0", url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/" },
  attribution: "Géorisques · Ministère de la Transition écologique / BRGM",
  metadata: ["https://www.georisques.gouv.fr/mentions-legales"],
  transformations: "Dossiers d’instruction SSP, secteurs SIS, installations classées et autres sites inspectés limités aux dix communes de la CCPMB. Emprises découpées aux limites communales, dossiers sols de même nom et emprise regroupés. Installations identifiées séparément par code AIOT, régimes Non ICPE conservés. Coordonnées officielles uniquement ; dates de mise à jour et d’inspection distinctes. Aucune classe sanitaire calculée.",
};
const OPEN_LICENSE = { id: "etalab-2.0", url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/" };
export function rightsForDataset(key) {
  if (key === "atmo-index" || key === "atmo-index-history") return {
    license: ATMO_RIGHTS.license,
    attribution: "Source ATMO Auvergne - Rhône-Alpes : Indice communal de la qualité de l'air sur la région Auvergne - Rhône-Alpes",
    metadata: ["https://ids.craig.fr/geocat/srv/api/records/b3e869c1-82f7-4345-80d6-c80dba21c0ae/formatters/xml"],
    transformations: "Extrait des dix communes CCPMB. Historique séparé de la fenêtre courante. Codes, couleurs, dates d’échéance et de diffusion conservés. Base dérivée sous ODbL 1.0. Prévision quotidienne communale, pas mesure ponctuelle aux stations.",
  };
  if (key.startsWith("geodair-")) return {
    license: { id: "Licence-Ouverte", url: "https://www.geodair.fr/donnees/api#block-useragreementsblockforgeodairgp" },
    attribution: "Atmo Auvergne-Rhône-Alpes · Geod’air / LCSQA-Ineris",
    metadata: ["https://www.geodair.fr/donnees/api", "https://www.geodair.fr/a-propos"],
    transformations: "Extrait de la station Passy FR33220. Horaires UTC normalisés en timestamps, unités normalisées, valeurs invalides conservées à null ; valeurs publiées et brutes, type de valeur, validité et qualité conservés séparément. Historique annuel et prélèvements différés distincts des mesures horaires. Dates de mesures et d’import conservées. Résultats susceptibles de révision. La version de la Licence Ouverte n’est pas précisée dans les CGU.",
  };
  if (key.startsWith("air-")) return ATMO_RIGHTS;
  if (/^emissions(?:-\d{4})?$/.test(key)) return {
    license: OPEN_LICENSE, attribution: 'Ministère de la Transition écologique · Géorisques / IREP',
    metadata: ['https://www.georisques.gouv.fr/mentions-legales'],
    transformations: 'Déclarations annuelles des établissements des dix communes CCPMB. Quantités, milieux, unités et mentions de seuil conservés. Années archivées séparément, sans assimiler émissions déclarées et concentrations mesurées.',
  };
  if (key === "georisques") return GEORISQUES_RIGHTS;
  if (key.startsWith("atmo-model-")) return {
    license: ATMO_RIGHTS.license,
    attribution: "Source ATMO Auvergne - Rhône-Alpes : Cartes annuelles, édition et légende indiquées dans chaque export",
    metadata: [`https://www.data.gouv.fr/datasets/cartes-annuelles-${key.match(/^atmo-model-history-(\d{4})-/)?.[1] ?? '2025'}`],
    transformations: "Rendu WMS EPSG:3857 à la palette officielle, limité à 4096 pixels sur le grand côté et masqué aux dix communes CCPMB. Image de présentation, pas une grille de concentrations numériques. Code et paramètres de transformation publiés ; base source sous ODbL 1.0.",
  };
  if (key === "cerema-light") return {
    license: OPEN_LICENSE, attribution: "Cerema · OFB · DarkSkyLab — Cartographie nationale des pratiques d’éclairage nocturne, édition communale 2026",
    metadata: ["https://www.data.gouv.fr/datasets/cartographie-nationale-des-pratiques-declairage-nocturne"],
    transformations: "Extraction des dix communes CCPMB, radiance mensuelle et dates estimées de changement. Pas de données infracommunales.",
  };
  if (key === "traffic") return {
    license: OPEN_LICENSE, attribution: "DDT de Haute-Savoie · comptages des gestionnaires routiers · carte « Trafic routier » de la préfecture",
    metadata: ["https://www.haute-savoie.gouv.fr/Actions-de-l-Etat/Votre-departement/Deplacements/Trafic-routier", "https://www.data.gouv.fr/datasets/trafic-routier-en-haute-savoie"],
    transformations: "Tronçons des routes A40, D1205, D909, D1212, D13, D39, D902, D339 et N205 découpés aux dix communes CCPMB. Moyennes journalières annuelles (TMJA) de l’édition la plus récente ; part de poids lourds calculée à partir des TMJA poids lourds et tous véhicules du même point de comptage, arrondie à 0,1 %. Comptages manquants laissés à null, jamais repris d’une autre année ou d’un tronçon voisin. Années antérieures à 2015 conservées depuis l’ancien export du catalogue.",
  };
  if (key === "pesticide-purchases") return {
    license: OPEN_LICENSE, attribution: "OFB · BNV-D · Agences de l’eau / Hub’Eau — achats de substances actives",
    metadata: ["https://www.data.gouv.fr/dataservices/hubeau-vente-et-achat-de-produits-phytopharmaceutiques"],
    transformations: "Achats depuis 2013 pour les zones postales 74190, 74700, 74120, 74170 et 74920. Masses en kg ; quantités absentes ou confidentielles conservées à null. Pas de répartition entre communes ni de mesure de contamination.",
  };
  return {};
}
