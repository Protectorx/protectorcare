// SYNTHETIC NDIA market data for tests (R07): made-up districts and numbers, in the shape of the NDIA's September
// 2026 quarterly files (their exact column names, checked 2026-12-23 against the files and their data rules). Not real
// NDIA data. What the shape includes, as the real files do:
//   - each district again under StateCd "ALL" (a copy, to be skipped), and a national ALL/ALL row;
//   - "ALL" totals in every breakdown column, including SILorSDA in the utilisation file;
//   - counts written "<11" (suppressed) and "<4321" (a privacy-modified total: fewer than 4,321);
//   - "CapacityBuilding" in one file, "Capacity Building" in others; "State_Missing" / "MIS" rows;
//   - Market Concentration with older quarters, districts named "District~STATE", one spelt differently
//     ("Beta-Plains"), and a payment band column that is an attribute, not a breakdown.

// Participant numbers and plan budgets
export const PARTICIPANTS = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SuppClass,AvgAnlsdCmtdSuppBdgt,ActvPrtcpnt
30SEP2026,NSW,Alpha Valley,ALL,ALL,Core,"52,000.00",1200
30SEP2026,NSW,Alpha Valley,Autism,0 to 8,Core,"18,000.00",300
30SEP2026,NSW,Alpha Valley,Autism,9 to 14,Core,"21,000.00",<11
30SEP2026,NSW,Alpha Valley,ALL,ALL,CapacityBuilding,"9,000.00",1500
30SEP2026,NSW,Alpha Valley,ALL,ALL,ALL,"61,000.00",1600
30SEP2026,ALL,Alpha Valley,ALL,ALL,Core,"52,000.00",1200
30SEP2026,VIC,Beta Plains,Autism,0 to 8,Core,"20,000.00",100
30SEP2026,VIC,Beta Plains,Psychosocial disability,25 to 34,Core,"40,000.00",50
30SEP2026,ACT,Gamma Territory,ALL,ALL,ALL,"78,000.00",<4321
30SEP2026,State_Missing,Other,ALL,ALL,ALL,,<11
30SEP2026,ALL,ALL,ALL,ALL,Core,"50,000.00",600000
`;

// Active providers: ALL rows for Alpha Valley and Gamma Territory; for Beta Plains only the breakdown (not additive).
export const PROVIDERS = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SuppClass,PrvdrCnt
30SEP2026,NSW,Alpha Valley,ALL,ALL,Core,300
30SEP2026,NSW,Alpha Valley,ALL,ALL,Capacity Building,<11
30SEP2026,NSW,Alpha Valley,ALL,ALL,ALL,400
30SEP2026,ALL,Alpha Valley,ALL,ALL,Core,300
30SEP2026,VIC,Beta Plains,Autism,0 to 8,Core,20
30SEP2026,VIC,Beta Plains,Psychosocial disability,25 to 34,Core,35
30SEP2026,ACT,Gamma Territory,ALL,ALL,ALL,120
`;

// Market concentration: every quarter in one file; "31DEC2025" sorts after "30SEP2026" as text but is older.
export const CONCENTRATION = `RprtDt,StateCd,SrvcDstrctNm,SuppClass,PymntShareOfTop10,PymntBnd
30JUN2026,NSW,Alpha Valley~NSW,Core,51%,50m - 100m
30SEP2026,NSW,Alpha Valley~NSW,Core,45%,50m - 100m
30SEP2026,VIC,Beta-Plains~VIC,Core,72%,< 1m
31DEC2025,VIC,Beta-Plains~VIC,Core,10%,< 1m
30SEP2026,MIS,Delta~SA,Core,50%,1m - 5m
`;

// Utilisation of plan budgets: SILorSDA is a breakdown with ALL totals; lower-case suppclass.
export const UTILISATION = `RprtDt,StateCd,SrvcDstrctNm,DsbltyGrpNm,AgeBnd,SILorSDA,suppclass,Utlstn
30SEP2026,NSW,Alpha Valley,ALL,ALL,ALL,Core,74%
30SEP2026,NSW,Alpha Valley,ALL,ALL,Yes,Core,90%
30SEP2026,VIC,Beta Plains,Autism,0 to 8,ALL,Core,60%
30SEP2026,VIC,Beta Plains,Psychosocial disability,25 to 34,ALL,Core,80%
`;

// The same kind of file with plain-word column names, as the Explore Data tool may write them.
export const CONCENTRATION_PLAIN = `Report date,State,Service district,Support class,Share of payments to top 10 providers
30/09/2026,NSW,Alpha Valley,Core,45%
30/06/2026,VIC,Beta Plains,Core,72
`;
