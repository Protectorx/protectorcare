// SYNTHETIC NDIA market data for tests (R07): made-up districts and numbers in the shape of the NDIA's quarterly
// files (compact column names, and plain ones as the Explore Data tool writes them). Not real NDIA data.

// Participants and budgets: one district with ALL rows, one without (breakdown only), and a national row.
export const PARTICIPANTS = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SuppClass,AvgAnlsdCmtdSupptBdgt,PrtcpntCnt
30SEP2026,NSW,Alpha Valley,ALL,ALL,Core,52000,1200
30SEP2026,NSW,Alpha Valley,Autism,0 to 6,Core,18000,300
30SEP2026,NSW,Alpha Valley,Autism,7 to 14,Core,21000,<11
30SEP2026,NSW,Alpha Valley,ALL,ALL,Capacity Building,9000,1500
30SEP2026,NSW,Alpha Valley,ALL,ALL,ALL,61000,1600
30SEP2026,VIC,Beta Plains,Autism,0 to 6,Core,20000,100
30SEP2026,VIC,Beta Plains,Psychosocial,25 to 34,Core,40000,50
30SEP2026,ALL,ALL,ALL,ALL,Core,50000,600000
`;

// Active providers: ALL rows for Alpha Valley; for Beta Plains only the breakdown (not additive).
export const PROVIDERS = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SuppClass,PrvdrCnt
30SEP2026,NSW,Alpha Valley,ALL,ALL,Core,300
30SEP2026,NSW,Alpha Valley,ALL,ALL,Capacity Building,<11
30SEP2026,NSW,Alpha Valley,ALL,ALL,ALL,400
30SEP2026,VIC,Beta Plains,Autism,0 to 6,Core,20
30SEP2026,VIC,Beta Plains,Psychosocial,25 to 34,Core,35
`;

// Market concentration in plain words, shares as percentages.
export const CONCENTRATION = `Report date,State,Service district,Support class,Share of payments to top 10 providers
30/06/2026,NSW,Alpha Valley,Core,45%
30/06/2026,VIC,Beta Plains,Core,72
`;

// Utilisation as fractions.
export const UTILISATION = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SuppClass,Utlstn
30SEP2026,NSW,Alpha Valley,ALL,ALL,Core,0.74
30SEP2026,VIC,Beta Plains,Autism,0 to 6,Core,0.60
30SEP2026,VIC,Beta Plains,Psychosocial,25 to 34,Core,0.80
`;
