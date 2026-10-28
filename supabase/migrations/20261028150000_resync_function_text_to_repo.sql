-- Re-sync function text and comments in production to the repository (2026-10-28 drift check).
--
-- 142 public functions have the same behaviour in production and in a database built from these
-- migrations, but different source text: production's copies were applied with comments stripped, lines
-- re-wrapped, select-list aliases dropped, one string literal joined and one notification reading
-- 'Admin -> Registration' instead of 'Admin → Registration'. 24 function comments differ the same way.
-- Text matters because migrations that patch a function by matching its text pass in CI and fail in
-- production when the text has drifted.
--
-- Each statement below is the repository's own definition (pg_get_functiondef of the replayed database),
-- so on any database built from migrations this changes nothing. CREATE OR REPLACE keeps each function's
-- owner, grants, SECURITY DEFINER and search_path, which already match.
--
-- The guard refuses to run if any function's body is neither production's text at the drift check nor the
-- repository's, so a function changed since then is never overwritten with older text.

do $$
declare
  r record;
  v_oid regprocedure;
  v_md5 text;
  stale text := '';
begin
  for r in select * from (values
    ('public._caller_delivery_entity(uuid)', '5d9f2bc992604722d14f97b15a8862b3', '39fe999b418c123c4445e1b519d76092'),
    ('public._pcr_apply(profile_change_requests)', 'ae67dc5b79e8ce8ebfa0d7375a947bed', 'cd4219a68fcbba614d451b42dce3f70e'),
    ('public._role_label(uuid)', '3a6ea56c881b7dfdaf9a4ccce21d60a7', '1a3b0086f59516efb15c54db34d0daef'),
    ('public.acknowledge_fairness_alert(uuid,text,boolean)', '2964f788063da0f6a3125361cbcee8e7', 'c631cb83ddc0db4a86b5e007d9616354'),
    ('public.act_on_approval(uuid,text,text)', 'e62cb76af1034bfcba0a4afcb4dbb86e', 'cdd86479c0e9bb979be3ef73654bb37a'),
    ('public.activate_roc_version(uuid)', '985265873ed8a8e6ad02dc130fdc2ffb', '3ce6e2a970fff36808d7dde10ee8dfd1'),
    ('public.add_business_days(timestamp with time zone,integer,text)', '21beabcf8c69573575e8b1be81464f90', '62d77f2953e353960e5735b2aa6535ac'),
    ('public.ai_connection_status()', '59fa0ea0c477a145eabb561099a888b9', 'f19e81d1944d7cbbc113627a9a077b4d'),
    ('public.ai_extraction_stats(text)', '07f9c6372d96540f4a83f444403ea042', '206fd46d2a35b49d7ac5315f71dccd4d'),
    ('public.attach_pm_intake_file(uuid,text,text,integer)', 'e75511bf824a328e56aaa7b8ca66a680', '4f188a229829986fb08daf90342fffa3'),
    ('public.auditor_begin_session()', '12d2c0e2e5b006f0866f987fe84cb5f0', 'd01c0132f4bab98698e0b579c10c9059'),
    ('public.authorize_shift(uuid,text,boolean,text)', '5bff708c4454178149edf7b4f4de9be6', '33635be5bff1bdea81865180d1329038'),
    ('public.can_see_field(text,text)', '36c5496a140edf8ccd35ba405e071425', '98b1d3fcd6bc2fb1494780620dc19060'),
    ('public.cancel_profile_change(uuid,text)', '169ea96f9d6467672e4062fd77252f29', 'dcfba86e576238b6c1d06be70c2e1877'),
    ('public.claim_auditor_access()', '969dd019bfb5c3f417161c0494ab68d0', '7b2f7e109ecf641dcef3fabee569e535'),
    ('public.claim_family_access()', 'd150478f906a394868c92e70b49b985f', '13d8e9a1ab6526bc266f8c1726219d44'),
    ('public.classification_config_key(text,text)', '28b57ad6b4b7ae1f6c8e8dd145ff00cb', '9990d889872ba5b6c90d3f232f45b26d'),
    ('public.clear_ai_connection()', 'ca778c3d6fdd7e5aea72115d48cde22c', '1b2c66696ecc3f7a4cf6f4067018e156'),
    ('public.client_record_for_caller(uuid)', '9c56e2053410ed7b3f163f129f6283a2', '48c98e3757e854d0be65b38d74f93fc5'),
    ('public.clinical_source_rank(text)', 'c3d45c8862aa584dbff7ac27300d24b6', '7dfb5700ead51fa3f5adcd485dcb781c'),
    ('public.complete_breach_assessment(uuid,boolean,text,text)', '5245f05e12f677fcff17a73a7117fd93', '0cc83620b0779b865922b33499333a98'),
    ('public.compute_fairness_metrics(date,date)', 'b9267975ce080fc157515e0e1245867c', '5fe3c2156e8d1578d978c5686f9776b7'),
    ('public.compute_intake_completeness(uuid)', '98bf979e7b15765c86b4aad4fa335978', '16ed73e4c208882aeee4c4673fc3ce3b'),
    ('public.convert_submission_to_client(uuid)', 'e92e1cb876ff288658ef81fa9503389d', '434749d693c6ed365945e69b0ce638ae'),
    ('public.convert_submission_to_incident(uuid,uuid,text,text)', '74f01e2d697ac7ec16473e0ee8af338d', '464f065fff58127598d4a2dfc81e9b90'),
    ('public.create_api_client(text,text[],boolean)', '416b81b089b9abe81a100979434ec470', '959de904e7b272f224985ee966492321'),
    ('public.create_billing_run(text,date,date,text)', '8c802abce0b7893fc5af21d7aecb0b91', '9615624ed422f4c2970a5076548d1a83'),
    ('public.create_pm_invoice_intake(uuid,text,text,text,integer,uuid,text)', 'a035987887e7c8af23c85ee2501841e8', '68ed69ef1ce3d22348cd1108820c4fcb'),
    ('public.create_tenant_group(text)', 'e12e862494ea578d94b11469d31abc16', 'db812940e6ef7792a6f9c5f733e37b37'),
    ('public.cutover_tenant_to_award(uuid)', '3b42efc5104cedf42dd5fd31c36486cf', '1488f68fa00ee991da9b02ff3ea019b9'),
    ('public.decide_service_change_request(uuid,boolean,text,text)', '9d107cdd3ed940dbdd5418f8662fddd9', 'a2f74c1dbbf59060f9d03f15c2c8bff3'),
    ('public.decrypt_client_pii(uuid)', '52db8db546f1664c4ef0fe83cac51e16', '9109bd683583e41fea8bca3a2b5eb96a'),
    ('public.decrypt_clients_ndis(uuid[])', 'fb901a0f3704b00a8fb83d42d623b9ba', '25e395413baa770bd2bf7dac8d5aa418'),
    ('public.disengage_subcontractor(uuid,uuid)', '438ea1dffe09d6ec832b3e2666870fcf', '8acdafe73f184aa302d2a3a35fcf1d6e'),
    ('public.enable_upload_enforcement(text,boolean)', 'c3033a3c864b981332e7973b6c44cb3c', '35df64b0dc31c2d1371cd4e37486b13a'),
    ('public.enforce_demo_requests_rate_limit()', 'fbb1ce82ab96f582b81e2f3487949ff1', 'c9c98df64835dfd23d3bd06e47254d5a'),
    ('public.enforce_invoice_source_integrity()', '9211f11bfca34a451dce585c85e68f43', '145b3e92258344491836b4a8ec6f0470'),
    ('public.ensure_pm_invoice_review(uuid)', '66c75bebd45caca713475ec871a906c3', '744e1f2827fbf99cf451ed3b76488f98'),
    ('public.ensure_provider_link(uuid)', '0f5161407d2a3e4fb792791e8f4fb12a', 'ca12a3e05fe79d9f6295442995e9a527'),
    ('public.escalate_regulatory_deadlines()', 'd8fc25f5d1618f2bb2ea4881c4cb7eab', '6403d4ec038cddd629aacb559261bc89'),
    ('public.expire_stale_shift_offers()', 'b1f6ac3f8f9b82c10535b0f023e53180', 'f9002d4ef30ef9cb9f2313696663dbb0'),
    ('public.file_belongs_to_my_tenant(text)', 'ebe87a3286f9f59e937577b79ef91481', 'dffd348f661aae80568db203ec39d51b'),
    ('public.funding_period_status(uuid,date)', 'af3a914b721407066f3ae886527ae3d8', '05e012af37e893066fc949986aa54d3b'),
    ('public.funding_periods_at_risk(date)', 'f335e8877ba4fa98b4e6266eaa40f4aa', 'b497dc1614c852c350ffa6793a1cffaa'),
    ('public.get_ai_connection_secret(uuid)', '5e5aab27857f57e8de4c8c640ce14ba3', 'f4a36bdbef958a07fdf7b903631625bc'),
    ('public.get_conflict_disclosure_register(uuid,integer)', '28fe3a08a9fc15e267fa3b6bc77e94ce', '905cdcbb2968dcba0a3ea73470faab78'),
    ('public.get_entity_caseload_utilisation()', '4444dfaa11990be357a4beefe9b79618', '2c28322bd2a091e9bbdca1716c4c6cac'),
    ('public.get_my_coordination_billing()', 'd4a50e002761896f2cd21fa4f32587da', '3e50f60564026407feafc8f540868115'),
    ('public.get_my_entity_profile()', 'ff0c269d0ec026106197bdf0808e1654', '9d6ce7a57c81aea6bf82240d9a18b677'),
    ('public.get_my_job_offers()', '3c977d08b538674fe8da4c89ffd27e13', '1a93adc0388ef5d6ac49b028ffded7b5'),
    ('public.get_my_participant_submissions()', '58a2b45f6d595c110c9b636ff0893fe9', '3d3cb1989d934b60099278fd93b8a4b7'),
    ('public.get_participant_plan_statement(uuid,date,date)', 'a75be56887f17d85b67e823092293b3f', '3beb7ac44f273706b3e789c85e682b1a'),
    ('public.get_participant_submissions(uuid)', '39a93bee5b2315e4535148f650187ca9', 'fe550d2ab52e6d1371555ff05826828c'),
    ('public.get_pm_invoice_queue()', '88f7d76776908c1b891e8d3981fc5f87', '460018f13858bb69e336294054f03efd'),
    ('public.get_pm_payable_invoices(uuid)', '92ae47585dab32b42bf9879a5cacf1ce', '82e854b592aabfeb4ff53fa713639106'),
    ('public.global_search(text,integer)', 'bb31fcf2f48a0d0c80b439f5801836d2', 'ed855960d6b33e3a91db60b3278f037d'),
    ('public.grant_client_consent(uuid,text,text[],text,uuid,text,text,timestamp with time zone,text,text,text,uuid)', 'dcfb07068232c2b7713c756d5a5583dc', 'b603a69d164f4ddbbebfe3a68b0ff68b'),
    ('public.group_rollup(uuid,date,date)', 'aa99a8f079a3f8a2589fba44e5d84e33', '5432eeb937b45e7a818df990b372a5c6'),
    ('public.group_shared_metrics()', '904c9b603a76c4cd604ad8a8890b3250', '46b9592b2e5aa67aa5767c783efa26f8'),
    ('public.has_active_consent(uuid,text,text,text,uuid)', 'd8df5a50b62f7dabf8d7e835c89f7d07', '7ff15546f4787c26a00d77a5d0e2b5cf'),
    ('public.has_participant_consent(uuid)', 'c03e864c9bb95f6332ac3469b472748a', 'd3a59167507dde3148946da0a48d8903'),
    ('public.holiday_coverage_gaps(integer)', '0d4a654f27ce6aac485f4e74dcb39f1c', '6d3a807e41c44a80c6407e246c2def5c'),
    ('public.incident_notification_due(timestamp with time zone,uuid,text,smallint)', '8ea56f94733c433e94393a4e8774214f', '4f5ade2d2767f3be86760d646add2d2b'),
    ('public.invite_tenant_to_group(uuid,text)', '67700ef3259b9e66643943c10f883ed1', 'cd668e8c63605f2431cb5a22397155db'),
    ('public.is_valid_abn(text)', '1c7fe9ea12ef97676396ab9e4a0260c2', 'de8d47926225d3c6dae04033ed26aa47'),
    ('public.leave_tenant_group(uuid)', '15029d1a5f40b120172ba170ecd35a47', '60d5bd673e9dfcecff1dd9feb2d695dd'),
    ('public.link_my_employee_record()', 'a13d33ba6a79234c5ab82a1dbaf8ce51', '9c9f3809b1773bd6894949659f0acbe9'),
    ('public.location_rollup(date,date)', 'ebd60406869bbd37e29eaaf74369804f', 'acea2ea26a5220914951655131edbfaf'),
    ('public.lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text)', 'fd77d12ac3ffe87e8cbe5b9b68c38a03', '44a121226961c25fcb662b83eb2ceac7'),
    ('public.log_participant_note(uuid,text,text)', '7d2aca0a8f33fbac6caf7eb245a5c522', 'f29f0a615ecee815858c69fc5447c22e'),
    ('public.map_atsi_status(text)', '49735a66a946b5be1f4f0e02519977dd', 'b273a8cfa9a385ad553e31da8198b0f6'),
    ('public.ndis_provider_portal_data(uuid)', 'acc3cc37adc4abe4e7116b778e653ad5', 'c1491768ad835253f403ffa2305b6260'),
    ('public.next_invoice_number(uuid,text)', 'b9aa95f79bbc240e19b5d6fc2a510bf0', 'cc53e729a85052b28d437aed8afea6c9'),
    ('public.notify_managers_of_audit(uuid)', '775899d8e1b6fb00351aacb478d07d27', '69ed432d793ce3fd6e68beaee9e26d9b'),
    ('public.nudge_undeclared_registrations(text)', '7e97f20f4e82d3fc86dc2928e805be0c', 'eb32c2c9e648bb0aa4a9fcb2cc025758'),
    ('public.portal_user_tenant(uuid)', '03bdbc5428adc1f690f6752a0146c81b', '47672b3b38015e0d1eb781fd99d89dbc'),
    ('public.privacy_obligations_due(uuid)', 'd0ce415298f00f30f5c3be4086644f9c', '58de1215acd95ead530f7457cc81e7c7'),
    ('public.process_subcontractor_document_expiries()', '4490534b9ac15cfa626feccceac73440', '0b358d5f7feb36fe4587f489217bddec'),
    ('public.provider_respond_audit_note(uuid,text,text)', '912fca415bb0ba19df5ef25ef35bf160', '98e68a14a94dd981bd33e2069dd35958'),
    ('public.provision_sah_quarter_budget(uuid,integer,date)', '9eec4dd13f07709465dd3088e33e9be7', '7e8cd5c863206d7e89efcbea12b9f934'),
    ('public.raise_job_listing(uuid,text,text,numeric,date,text,text,text,text,uuid)', '86cabc3ceca24f1d95dc2385097d2556', 'ae1846f7e5823800ff7e6f3d1926904e'),
    ('public.record_ai_connection_check(uuid,boolean,text)', 'b07dae61dc2421a6e980178913f042b6', '9a1d6b514702e1a1d1eba12fc3a09721'),
    ('public.record_ai_field_review(text,uuid,jsonb,numeric,text)', 'b472d1924cc24fd1db94973152b80326', 'b7c074a8cfb95c31e0a3c32cc6c3e29d'),
    ('public.record_participant_provider_choice(uuid,uuid,text)', '58c80b2fded45c41b306a9cd25f53c91', '31f47497090e0a8ad7bf624a79e88429'),
    ('public.record_sc_audit_finding(uuid,text,text)', '8fc4588aebb6e0c7ad90570b763b39a3', 'b1313bea1745e65b19e167d87d1db7ba'),
    ('public.record_service_agreement_signed(uuid,text,text)', 'c34ce50d09ba730bc36c76d60d09c0f8', '97e0916b93a928c2c4f105a1a14949c2'),
    ('public.redeliver_webhook(uuid)', 'acf94101b76bc3b9c340a39886d532f1', 'b000afdcf91993a24508170b22612dde'),
    ('public.registration_workflow_status()', 'f56b7b8acd1d2bc93124d49f37de7dce', '4f982403bbdc8584397eb6ed737a7e17'),
    ('public.reject_pending_care_plan(uuid,text)', '244f4084faa549070fae277999b4e794', 'afc3d7663d82ecc61746f519ccbee996'),
    ('public.reject_pending_hcp_prices(uuid[],text)', '42b1c3d80c2a68c75645f25391f6d89a', '4e5b9dbaebfac3b30e77ed102d592e26'),
    ('public.request_service_change(uuid,text,text,text,numeric,text,text,text,text,text,uuid,text)', '8235fe0953e08027cac7078326f89ea5', '900472a61ce721f5903a783549990b07'),
    ('public.resolve_shift_engagement(uuid)', '09a025e381ea5526a119c81eab0028e9', '38a5c556ebce3766d00fc684fa9e2bcc'),
    ('public.respond_to_group_invite(uuid,boolean)', '703789fa006b6d0a99ace26ce9e4d13d', '0f7f80ca94166e5a4fb37f3aaec868e9'),
    ('public.review_manual_timesheet(uuid,boolean,uuid,text)', 'aa679c102fb3428e5d9b769ab62d0eff', '0c53bb3426da28e5ad398d3101dc8a3e'),
    ('public.revoke_client_consent(uuid,text)', '062f339aec96ae59c6e2313bed1396a4', 'b06683e42949a8e5c1f755f4cad2a39e'),
    ('public.run_plan_review_triggers()', '26f69872076f7bab2f8f570a042eec5a', 'f8461c6a68d9175baac47d5f90fe12d0'),
    ('public.sah_carryover(uuid,date,date)', '7e87b1085a896bc780abd5b7e7dec08d', '87c62f7ee96534b20d3ecd6aa63a9148'),
    ('public.sample_sc_recommendations_for_audit(date,date,numeric)', '2d5f4707015a7479b22b1ffbd263181d', 'e2a7fd0478c13478f8bd48ad2c02a1ec'),
    ('public.set_ai_connection(text,text,text,text)', '16fd1fb843aa2485675fcf9cd0906af2', 'cda984de9876a8404058c7089a045bfd'),
    ('public.set_engagement_classification(uuid,text,text,integer,integer,integer,text,date,text)', '50fbce99d85aad166428e83cfc10179d', '8ffaf408a42f6c355c548ecb58f18fd9'),
    ('public.set_participant_engagement(uuid,uuid,text)', 'f3041a4c134ddbb2435b7a74b82bd256', '7c625be9fa8d8618a5c7edce68cdcc27'),
    ('public.set_provider_register_source(text,text,text,text,boolean)', '84fd3990a01bb5acb7985195448ba245', '512a46baf91a5747714c4d077da185a2'),
    ('public.set_tenant_registration(text,text,text,uuid)', 'cba92f7cd117d85940bb7f77ae36656f', '5b3cad5e6a4cc3b1d384e45ea960a005'),
    ('public.start_approval_workflow(text,uuid,text,numeric)', '7aeb61e7219e22bbc124e70c65a58870', 'e8802c1c2d2b67293cda4e962f100cd0'),
    ('public.tenant_plan_set_cap()', 'e51c4ecad79cdbf57d038ff21c7b1280', '826963a85d215bdd18342907de6b8669'),
    ('public.tg_attendance_roster_guard()', '1ab87c4eda5c3b86c475843a4bfe99dc', 'cd02af4b5db619595ead5adeddf8942d'),
    ('public.tg_audit_logs_chain()', 'e8219328989c83a501f9433b91c39c50', '01d8f9ebdc11a640b7aed266495ba2b1'),
    ('public.tg_audit_row()', '4c509fda2011e50cf3b5331c5f2d576f', '375c96d4adfacb3a9252ea1b10ff9e90'),
    ('public.tg_block_auditor_writes()', 'c4aa94bc19c3fd54585204784eb9c7c7', '0f3dfb5f10ae3772854059d7f07113e8'),
    ('public.tg_breach_clocks()', 'a2dc4ee19b4e1f38876b9d8cb0e0744c', 'b716526983a42bb0c9d202b0135433fd'),
    ('public.tg_bridge_privacy_complaint()', '32ab6f4916906cb9b06734b7759bc1af', 'f5b5dafa5fa3aa6fca70bc2f75c19453'),
    ('public.tg_bridge_shift_compliance_incidents()', '14e7f89b6600a32876ab8dc662b10dfd', 'f26e9c930162e9e4fc9ba9deae842b46'),
    ('public.tg_care_plans_encrypt_pii()', 'c6dc2c3a7550bd7690c170038b500f91', 'ee6c17f693b180e28c9029ab2ca9d8b6'),
    ('public.tg_client_shift_no_overlap()', 'a0da00b4151b05a3d50d26650681166f', '5d668eda8ccf9f59fb5ace32018ff7d5'),
    ('public.tg_clients_encrypt_pii()', 'e51e8a96e517042980778f669cb91273', 'd7322d9ee1f57f16f57bccdd1b84e831'),
    ('public.tg_encrypt_entity_bank()', 'ebcfc29df2061b7feecd93fe28a0c7bc', '5f4c6c5f131f148cfadc1d0137a85a6a'),
    ('public.tg_job_listing_notify()', '4140c356c3abf502149f00529787d983', '659ee359dd3e7724b0b3c80ebc2eff99'),
    ('public.tg_link_esigned_agreement()', '60da17417c05a6062f3682e60782389d', 'a0a8ec08cfee7ccb1a1448a2ac305183'),
    ('public.tg_ndis_claims_encrypt_pii()', 'c6dc2c3a7550bd7690c170038b500f91', 'ee6c17f693b180e28c9029ab2ca9d8b6'),
    ('public.tg_notify_registration_declared()', '17f8927e6a3c3217b2942231533dbf3f', '9471562ffe5bc854c0cbe35f94b26979'),
    ('public.tg_ops_exception_apply_action()', '47760128bbcd3d8b4f8c1dba853bc919', '5d24cd637e3538064a58d94aac1194d3'),
    ('public.tg_privacy_complaint_clocks()', '98d2a7a4b0aeea5c78dc373b607ba32e', '546b81c3e6709bedc11bf85d854c845a'),
    ('public.tg_proda_claim_queue_encrypt_pii()', 'c6dc2c3a7550bd7690c170038b500f91', 'ee6c17f693b180e28c9029ab2ca9d8b6'),
    ('public.tg_remittance_hold_and_timing()', '6a996c50b25a7aba3f0738ed1a96d84e', 'b13c88ac68acf9572a0c3776b85a552b'),
    ('public.tg_roc_immutable()', 'c7fb65d71640fe1ae7f1291cd745257d', 'aeea9e1a9d1e3a36aadcbf2823780f61'),
    ('public.tg_subscriptions_guard_billing()', '8c4ded030334cff703097181b45e78e4', 'fe225605eb17c0569036f0eceeb8bb66'),
    ('public.tg_tenants_guard_billing_columns()', 'fc5c9885d2ead4748417a765f5387156', 'b670ba44f033ac1ffcafe2335985ef57'),
    ('public.unattributed_upload_scans()', 'a0293403c06f95efc6b18ec188bf996a', '23ca9403601bc7386e1761ab27acc442'),
    ('public.update_my_entity_contact(uuid,text,text,text)', '317e41594531ead1ce42d569c298af96', 'efd372f537a3bf1a684985b3cfcb4874'),
    ('public.upload_read_allowed(text,text,timestamp with time zone)', '81a1c2b5898c659f6a6cf096ecf892ce', 'eaf4d315d0aee71d68644c4178ac0fa6'),
    ('public.upsert_client_allergy(uuid,text,text,text,text,uuid,text)', '4f6758e5bfd0e6c9f0913ba59acfb4dc', 'beb5db777912dd6c10e92819579760f6'),
    ('public.validate_provider_registration(uuid,text)', '24faedce37fff34a23534019121fe221', 'f8d8f76d6ee9b6c74919a2a32e499226'),
    ('public.worker_mobile_add_expense__pre_br1(text,text,numeric,text)', '3c269e1aec154a513c862574456890ae', '9162e95dcfd886ed1f318999317e6309'),
    ('public.worker_mobile_add_manual_timesheet__pre_br1(text,date,time without time zone,time without time zone,text)', 'fcb2759cd0c91c56509a58f272cfcfe7', '4ef44bc163572001a3679c940758b501'),
    ('public.worker_mobile_check_in(text,uuid,double precision,double precision)', '0ce95d58b267b2bd17e243d4d04e823b', '82e94eab9fee0dc25a25cf6e5f5db450'),
    ('public.worker_mobile_clock_out(text,uuid,double precision,double precision,text)', '6d8df78701369aeddff398a187293f28', '406b4b154edd39b2c26c1c9415eecfa3'),
    ('public.worker_mobile_complete_shift(text,uuid,double precision,double precision,text,jsonb,numeric,boolean,jsonb,jsonb,text,text,boolean)', '96196c0c38686658dfeae1561ae4ebf4', '135252f821a3b8123e43294dea8728c9'),
    ('public.worker_mobile_get_alerts(text)', 'e65971a0e7c744f1bcaca8ad672b423e', '844626fe2c719d9f5f878f3182926858'),
    ('public.worker_mobile_get_shift(text,uuid)', 'cd3c8269606229db4a5a8ebe20d9803d', '36f9d42dcadbbd1aefc0c65f20d3b81e'),
    ('public.worker_mobile_invite_code_issue(text,text)', '42574cab4a70d3861ed1b0fda010e4fe', '9670b7e3872aa3ac5c084e3ae8abfb02'),
    ('public.worker_mobile_request_profile_change__pre_br1(text,text,jsonb)', '7aaea9946cb52c0fe5fcd8495c81d2dd', '101762ea01d8eb79eb7735919c470486'),
    ('public.worker_mobile_save_onboarding(text,text,date,text,text)', '3e850dccf3f95ed1dfb314b40412f0d0', '7908313aa47a533c33896f50c7a8b362')
  ) t(sig, prod_md5, repo_md5)
  loop
    v_oid := to_regprocedure(r.sig);
    if v_oid is null then
      stale := stale || ' ' || r.sig || ' (missing)';
      continue;
    end if;
    select md5(prosrc) into v_md5 from pg_proc where oid = v_oid;
    if v_md5 not in (r.prod_md5, r.repo_md5) then
      stale := stale || ' ' || r.sig;
    end if;
  end loop;
  if stale <> '' then
    raise exception 'function text changed since the 2026-10-28 drift check; regenerate this re-sync:%', stale;
  end if;
end $$;

CREATE OR REPLACE FUNCTION public._caller_delivery_entity(_participant_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
  -- Owner/member of an entity actively engaged to the participant (PM/SC engagement or provider allocation).
  SELECT b.id
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active
    AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe
                  WHERE pe.entity_id = b.id AND pe.participant_id = _participant_id AND pe.status = 'active')
       OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a
                  WHERE a.provider_id = b.provider_id AND a.participant_id = _participant_id AND a.status = 'active')) )
  UNION
  -- Provider field worker: an active employee of a provider that is actively allocated to the participant.
  SELECT b.id
  FROM public.employees e
  JOIN public.business_entities b ON b.provider_id = e.provider_id
  JOIN ndis.provider_allocations a ON a.provider_id = e.provider_id
  WHERE e.user_id = auth.uid() AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL
    AND a.participant_id = _participant_id AND a.status = 'active'
  LIMIT 1;
$function$
;

CREATE OR REPLACE FUNCTION public._pcr_apply(r profile_change_requests)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE c jsonb := r.requested_changes; sensitive text[] := ARRAY['bank_account_number','super_member_number','super_usi']; k text; scrub jsonb := '{}'::jsonb;
BEGIN
  IF r.field_section = 'bank' THEN
    UPDATE public.employees SET
      bank_bsb            = COALESCE(c->>'bank_bsb', bank_bsb),
      bank_account_number = COALESCE(c->>'bank_account_number', bank_account_number),
      bank_account_name   = COALESCE(c->>'bank_account_name', bank_account_name),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'super' THEN
    UPDATE public.employees SET
      super_fund_name     = COALESCE(c->>'super_fund_name', super_fund_name),
      super_member_number = COALESCE(c->>'super_member_number', super_member_number),
      super_usi           = COALESCE(c->>'super_usi', super_usi),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'emergency_contact' THEN
    UPDATE public.employees SET
      emergency_contact_name         = COALESCE(c->>'emergency_contact_name', emergency_contact_name),
      emergency_contact_phone        = COALESCE(c->>'emergency_contact_phone', emergency_contact_phone),
      emergency_contact_relationship = COALESCE(c->>'emergency_contact_relationship', emergency_contact_relationship),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSE
    RAISE EXCEPTION 'unsupported change section: %', r.field_section;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, auth.uid(), 'profile_change_applied', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));

  -- Scrub sensitive plaintext now that the real value is encrypted on employees.
  FOREACH k IN ARRAY sensitive LOOP
    IF c ? k THEN scrub := scrub || jsonb_build_object(k, public._pcr_mask_tail(c->>k)); END IF;
  END LOOP;
  IF scrub <> '{}'::jsonb THEN
    UPDATE public.profile_change_requests SET requested_changes = requested_changes || scrub WHERE id = r.id;
  END IF;
END; $function$
;

CREATE OR REPLACE FUNCTION public._role_label(_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  -- Coordinators are people with active coordinator assignments; everyone else by their app role.
  select case
    when exists (select 1 from public.coordinator_assignments ca where ca.user_id = _user_id and ca.is_active) then 'Coordinator'
    else (select case r.role::text
                   when 'platform_admin' then 'Platform Admin' when 'company_admin' then 'Provider Admin'
                   when 'manager' then 'Provider Manager' when 'employee' then 'Support Worker'
                   else initcap(replace(r.role::text, '_', ' ')) end
            from public.user_roles r where r.user_id = _user_id
           order by case r.role::text when 'manager' then 1 when 'company_admin' then 2 when 'platform_admin' then 3 else 4 end
           limit 1) end;
$function$
;

CREATE OR REPLACE FUNCTION public.acknowledge_fairness_alert(_alert_id uuid, _resolution text DEFAULT NULL::text, _ndis_notified boolean DEFAULT NULL::boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_alert public.fairness_alerts;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_alert FROM public.fairness_alerts WHERE id = _alert_id;
  IF v_alert.id IS NULL THEN RAISE EXCEPTION 'alert not found'; END IF;

  IF NOT (
    public.has_role(v_uid, 'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) = v_alert.tenant_id
        AND (public.has_role(v_uid, 'company_admin'::app_role)
          OR public.has_role(v_uid, 'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this alert' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.fairness_alerts
  SET acknowledged_at = COALESCE(acknowledged_at, now()),
      acknowledged_by = COALESCE(acknowledged_by, v_uid),
      resolution      = CASE WHEN _resolution IS NULL THEN resolution
                             ELSE NULLIF(btrim(_resolution), '') END,
      -- resolved_at is set only when a resolution is actually written, so "acknowledged" and
      -- "resolved" stay distinguishable in the record.
      resolved_at     = CASE WHEN NULLIF(btrim(COALESCE(_resolution, '')), '') IS NOT NULL
                             THEN COALESCE(resolved_at, now()) ELSE resolved_at END,
      ndis_notified   = COALESCE(_ndis_notified, ndis_notified)
  WHERE id = _alert_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_alert.tenant_id, v_uid, 'fairness_alert_actioned', 'fairness_alerts',
          jsonb_build_object('alert_id', _alert_id, 'severity', v_alert.alert_severity,
                             'resolution', _resolution, 'ndis_notified', _ndis_notified));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.act_on_approval(_instance_id uuid, _action text, _notes text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid; v_i record; v_wf record; v_eff jsonb;
  v_role text; v_next int; v_steps int; v_status text; v_sla int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _action NOT IN ('approve','reject') THEN RAISE EXCEPTION 'invalid action'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_i FROM public.approval_instances WHERE id = _instance_id AND tenant_id = v_tenant;
  IF v_i.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF v_i.status <> 'pending' THEN RAISE EXCEPTION 'not pending'; END IF;
  SELECT * INTO v_wf FROM public.approval_workflows WHERE id = v_i.workflow_id;
  v_eff := COALESCE(v_i.steps, v_wf.steps);
  v_role := v_eff->v_i.current_step->>'approver_role';
  IF NOT (public.has_role(v_uid,'platform_admin'::app_role)
      OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = v_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  v_steps := jsonb_array_length(v_eff);
  IF _action = 'reject' THEN
    v_status := 'rejected'; v_next := v_i.current_step;
  ELSE
    v_next := v_i.current_step + 1;
    v_status := CASE WHEN v_next >= v_steps THEN 'approved' ELSE 'pending' END;
  END IF;
  v_sla := CASE WHEN v_status = 'pending' THEN NULLIF(v_eff->v_next->>'sla_hours','')::int ELSE NULL END;
  UPDATE public.approval_instances SET
    status = v_status,
    current_step = CASE WHEN v_status = 'pending' THEN v_next ELSE current_step END,
    sla_deadline = CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE sla_deadline END,
    history = history || jsonb_build_object('event',_action,'step',v_i.current_step,'by',v_uid,'at',now(),'notes',_notes),
    updated_at = now()
  WHERE id = _instance_id;
  RETURN v_status;
END; $function$
;

CREATE OR REPLACE FUNCTION public.activate_roc_version(_version uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v public.sil_roc_versions;
  b record; v_sum numeric; v_bad text;
  v_blocks int; v_superseded int := 0;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may activate a roster of care' using errcode = '42501';
  end if;
  select * into v from public.sil_roc_versions where id = _version for update;
  if v.id is null then raise exception 'RoC version not found'; end if;
  if v.tenant_id <> public.get_user_tenant_id(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if v.status <> 'draft' then
    raise exception 'only a draft can be activated (this version is %)', v.status;
  end if;
  -- Hard gate 3: the author of a record is never its sole approver.
  if v.created_by is not null and v.created_by = v_uid then
    raise exception 'the RoC author cannot activate their own version — a second staff member must review and activate'
      using errcode = '42501';
  end if;

  select count(*) into v_blocks from public.sil_roc_blocks where roc_version_id = _version;
  if v_blocks = 0 then
    raise exception 'the version has no coverage blocks — nothing to activate';
  end if;

  -- Every block's shares must sum to 1 and name only CURRENT residents of the
  -- house as at the effective date.
  for b in select id, day_of_week, start_time, shares from public.sil_roc_blocks
            where roc_version_id = _version
  loop
    select coalesce(sum(value::numeric), 0) into v_sum from jsonb_each_text(b.shares);
    if abs(v_sum - 1.0) > 0.001 then
      raise exception 'block dow=% %: resident shares sum to % — they must sum to 1',
        b.day_of_week, b.start_time, v_sum using errcode = '23514';
    end if;
    select key into v_bad from jsonb_each_text(b.shares) je(key, value)
     where not exists (
       select 1 from public.sil_residencies r
        where r.house_id = v.house_id and r.client_id = je.key::uuid
          and r.move_in_date <= v.effective_from
          and (r.move_out_date is null or r.move_out_date >= v.effective_from)
     ) limit 1;
    if v_bad is not null then
      raise exception 'block dow=% %: share participant % is not a resident of the house on %',
        b.day_of_week, b.start_time, v_bad, v.effective_from using errcode = '23514';
    end if;
  end loop;

  perform set_config('app.roc_activation', 'on', true);

  -- Close the incumbent: its effective range ends the day before ours starts.
  update public.sil_roc_versions
     set status = 'superseded',
         effective_to = v.effective_from - 1,
         updated_at = now()
   where house_id = v.house_id and status = 'active' and id <> _version;
  get diagnostics v_superseded = row_count;

  update public.sil_roc_versions
     set status = 'active', activated_by = v_uid, activated_at = now(), updated_at = now()
   where id = _version;

  perform set_config('app.roc_activation', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.tenant_id, v_uid, 'roc_version_activated', 'sil_roc_versions', _version,
          jsonb_build_object('house_id', v.house_id, 'version_no', v.version_no,
                             'effective_from', v.effective_from, 'superseded', v_superseded,
                             'author', v.created_by));

  return jsonb_build_object('activated', true, 'version_no', v.version_no, 'superseded', v_superseded);
end $function$
;

CREATE OR REPLACE FUNCTION public.add_business_days(_from timestamp with time zone, _days integer, _jurisdiction text DEFAULT 'NATIONAL'::text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_d date := (_from)::date; v_left int := _days;
begin
  -- Counts forward whole business days: Mon-Fri that are not a public holiday in NATIONAL or the
  -- given jurisdiction. Returns the same time-of-day on the Nth business day, which is EARLIER than
  -- end-of-day and therefore deliberately conservative (an internal deadline that never drifts past
  -- the legal one).
  while v_left > 0 loop
    v_d := v_d + 1;
    if extract(isodow from v_d) < 6
       and not exists (select 1 from public.public_holidays h
                       where h.holiday_date = v_d
                         and h.jurisdiction in ('NATIONAL', coalesce(_jurisdiction,'NATIONAL'))) then
      v_left := v_left - 1;
    end if;
  end loop;
  return _from + (v_d - (_from)::date) * interval '1 day';
end; $function$
;

CREATE OR REPLACE FUNCTION public.ai_connection_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; r public.tenant_ai_connections;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null then return jsonb_build_object('connected', false); end if;
  select * into r from public.tenant_ai_connections where tenant_id = v_tenant;
  if r.tenant_id is null then
    return jsonb_build_object('connected', false);
  end if;
  return jsonb_build_object(
    'connected', r.is_active,
    'provider', r.provider,
    'endpoint_url', r.endpoint_url,
    'model', r.model,
    -- Presence only. The key itself never leaves the database.
    'has_key', r.api_key_enc is not null,
    'verified_at', r.verified_at,
    'last_used_at', r.last_used_at,
    'last_error', r.last_error
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.ai_extraction_stats(_flow text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_approved int; v_rejected int; v_corrected int; v_auto int;
  v_human int; v_rate numeric; v_corr text[]; v_clean int; v_field_corr jsonb;
  v_required constant int := 500;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select
    count(*) filter (where action = 'approved'),
    count(*) filter (where action = 'rejected'),
    count(*) filter (where action = 'corrected'),
    count(*) filter (where action = 'auto_approved'),
    -- CLEAN confirmations: reviewed with nothing corrected. A legacy 'approved' row written before
    -- per-field review existed has fields_reviewed IS NULL and still counts, since it was a human
    -- approving the extraction as-is.
    count(*) filter (where action = 'approved' and coalesce(fields_changed, 0) = 0)
  into v_approved, v_rejected, v_corrected, v_auto, v_clean
  from public.ai_extraction_feedback
  where tenant_id = v_tenant and flow = _flow;

  v_human := coalesce(v_approved,0) + coalesce(v_rejected,0) + coalesce(v_corrected,0);
  v_rate := case when v_human > 0
    then round(coalesce(v_approved,0)::numeric / v_human, 4) else null end;

  select array_agg(notes order by created_at desc)
  into v_corr
  from (
    select notes, created_at from public.ai_extraction_feedback
    where tenant_id = v_tenant and flow = _flow
      and action in ('rejected', 'corrected') and notes is not null
    order by created_at desc limit 5
  ) s;

  -- The most-corrected fields are a far better prompt hint than free text: they say exactly WHERE
  -- the model is unreliable.
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_field_corr from (
    select jsonb_build_object('field', field_path, 'corrections', count(*),
                              'example_ai', min(ai_value), 'example_human', min(human_value)) as x
    from public.ai_field_corrections
    where tenant_id = v_tenant and flow = _flow and was_changed
    group by field_path order by count(*) desc limit 5
  ) t;

  return jsonb_build_object(
    'flow', _flow,
    'samples', v_human + coalesce(v_auto,0),
    'human_samples', v_human,
    'approved', coalesce(v_approved,0),
    'rejected', coalesce(v_rejected,0),
    'corrected', coalesce(v_corrected,0),
    'auto_approved', coalesce(v_auto,0),
    'approval_rate', v_rate,
    'confirmed_clean', coalesce(v_clean,0),
    'confirmations_required', v_required,
    -- Operator ruling: the AI may skip human review only after 500 CLEAN confirmations. A review
    -- where the human had to correct a field does NOT count, so a model that keeps erring never
    -- reaches the gate.
    'is_trained', (coalesce(v_clean,0) >= v_required),
    'recent_corrections', coalesce(to_jsonb(v_corr), '[]'::jsonb),
    'top_corrected_fields', v_field_corr
  );
end; $function$
;

CREATE OR REPLACE FUNCTION public.attach_pm_intake_file(_intake_id uuid, _file_path text, _file_mime text DEFAULT NULL::text, _file_size_bytes integer DEFAULT NULL::integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_entity uuid; v_tenant uuid; v_existing text; v_status text;
begin
  select entity_id, tenant_id, file_path, status
    into v_entity, v_tenant, v_existing, v_status
  from public.pm_invoice_intake where id = _intake_id;
  if v_entity is null then raise exception 'Intake record not found'; end if;

  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_entity and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if v_status in ('converted','rejected') then
    raise exception 'This intake is already %, its document cannot be changed', v_status;
  end if;
  if v_existing is not null and v_existing <> _file_path then
    raise exception 'This intake already has a document attached';
  end if;

  -- The path must sit under this entity's folder, matching the storage policy. Without this a
  -- caller could point their own intake row at another entity's object and read it back through
  -- the signed-URL flow.
  if _file_path is null or split_part(_file_path, '/', 1) <> v_entity::text then
    raise exception 'Document path does not belong to this entity';
  end if;

  update public.pm_invoice_intake
  set file_bucket = 'pm-invoices',
      file_path = _file_path,
      file_mime = coalesce(_file_mime, file_mime),
      file_size_bytes = coalesce(_file_size_bytes, file_size_bytes)
  where id = _intake_id;

  insert into public.upload_scans (bucket, path, tenant_id, declared_type, size_bytes, scan_status)
  values ('pm-invoices', _file_path, v_tenant, _file_mime, _file_size_bytes, 'pending')
  on conflict (bucket, path) do nothing;
end; $function$
;

CREATE OR REPLACE FUNCTION public.auditor_begin_session()
 RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamp with time zone, effective_expires_at timestamp with time zone, expired boolean, module_enabled boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  a public.auditor_assignments%rowtype;
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  -- The only place an auditor may write their own profile/role row (see tg_block_auditor_writes).
  perform set_config('protectorcare.auditor_self_service', 'on', true);

  select aa.* into a from public.auditor_assignments aa
   where aa.auditor_user_id = v_uid and aa.status in ('active', 'result_submitted')
   order by aa.assigned_at desc nulls last limit 1;

  if a.id is null then
    if exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = v_uid) then
      update public.profiles set tenant_id = null, updated_at = now()
       where id = v_uid and tenant_id is not null;
      perform set_config('protectorcare.auditor_self_service', 'off', true);
      return query select null::uuid, null::timestamptz, null::timestamptz, true, null::boolean;
    end if;
    return;
  end if;

  -- Tenant switched the Auditor Portal (or Compliance Docs) off: no tenant stamp, so no tenant reads.
  if not public.auditor_portal_enabled(a.tenant_id) then
    update public.profiles set tenant_id = null, updated_at = now()
     where id = v_uid and tenant_id is not null;
    perform set_config('protectorcare.auditor_self_service', 'off', true);
    return query select a.id, a.first_signed_in_at, null::timestamptz, false, false;
    return;
  end if;

  if a.first_signed_in_at is null then
    update public.auditor_assignments aa set first_signed_in_at = now()
     where aa.id = a.id returning aa.first_signed_in_at into a.first_signed_in_at;
  end if;

  insert into public.profiles (id, tenant_id, created_at, updated_at)
  values (v_uid, a.tenant_id, now(), now())
  on conflict (id) do update set tenant_id = excluded.tenant_id, updated_at = now();
  insert into public.user_roles (user_id, role) values (v_uid, 'auditor')
  on conflict (user_id, role) do nothing;
  perform set_config('protectorcare.auditor_self_service', 'off', true);

  -- One session-start entry per 8 hours (the portal re-checks every minute).
  if not exists (
    select 1 from public.audit_logs l
     where l.tenant_id = a.tenant_id and l.user_id = v_uid and l.action = 'auditor_session_started'
       and l.created_at > now() - interval '8 hours'
  ) then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (a.tenant_id, v_uid, 'auditor_session_started', 'auditor_assignment', a.id,
            jsonb_build_object('tier', 1, 'access', 'read_only', 'consent_gates', 'bypassed_logged'));
  end if;

  return query select a.id, a.first_signed_in_at, null::timestamptz, false, true;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.authorize_shift(_shift_id uuid, _role text, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  s record;
  v_bill jsonb := null;
  v_coord boolean;
  v_prov boolean;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _role not in ('coordinator', 'provider') then
    raise exception 'role must be coordinator or provider';
  end if;

  select * into s from public.client_shifts where id = _shift_id for update;
  if s.id is null then raise exception 'shift_not_found'; end if;

  if public.get_user_tenant_id(v_uid) <> s.tenant_id then
    raise exception 'not_authorised' using errcode = '42501';
  end if;

  if _role = 'coordinator' then
    if not (public.has_role(v_uid, 'manager'::app_role)
         or public.has_role(v_uid, 'company_admin'::app_role)
         or public.has_role(v_uid, 'platform_admin'::app_role)) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  else
    if not public.has_role(v_uid, 'platform_admin'::app_role) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  end if;

  if s.authorization_status = 'authorized' then
    return jsonb_build_object('status', 'authorized', 'already', true);
  end if;

  if not _approve then
    -- Clear BOTH legs so a later re-authorization starts clean (a rejection after one leg was
    -- recorded must not leave that leg to silently combine with a future opposite leg).
    update public.client_shifts
    set authorization_status = 'rejected',
        coordinator_authorized_by = null, coordinator_authorized_at = null,
        provider_authorized_by = null, provider_authorized_at = null,
        updated_at = now()
    where id = _shift_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorization_rejected', 'client_shift', _shift_id,
            jsonb_build_object('role', _role, 'note', _note));
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Two-person control: the same user may not satisfy both legs (a platform_admin qualifies as
  -- coordinator too, so without this one person could self-authorize end to end).
  if _role = 'coordinator' and s.provider_authorized_by is not null and s.provider_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
  end if;
  if _role = 'provider' and s.coordinator_authorized_by is not null and s.coordinator_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
  end if;

  if _role = 'coordinator' then
    update public.client_shifts
    set coordinator_authorized_by = v_uid, coordinator_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  else
    update public.client_shifts
    set provider_authorized_by = v_uid, provider_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  end if;

  select coordinator_authorized_at is not null, provider_authorized_at is not null
    into v_coord, v_prov
  from public.client_shifts where id = _shift_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, v_uid, 'shift_authorization_leg', 'client_shift', _shift_id,
          jsonb_build_object('role', _role, 'coordinator_done', v_coord, 'provider_done', v_prov, 'note', _note));

  if v_coord and v_prov then
    update public.client_shifts
    set authorization_status = 'authorized', subcontractor_liability = false, updated_at = now()
    where id = _shift_id;

    update public.shift_alerts
    set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
        resolution_notes = 'Shift authorized (coordinator + provider)'
    where shift_id = _shift_id and alert_type = 'unauthorized_subcontractor' and status = 'open';

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorized', 'client_shift', _shift_id,
            jsonb_build_object('note', _note));

    if s.status = 'completed' then
      begin
        v_bill := public.bill_completed_shift(_shift_id, v_uid);
      exception when others then
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'billing_failed', 'high', 'Shift authorized but billing failed', sqlerrm);
      end;
    end if;
  end if;

  return jsonb_build_object(
    'status', case when v_coord and v_prov then 'authorized' else 'pending' end,
    'coordinator_done', v_coord, 'provider_done', v_prov, 'billing', v_bill);
end; $function$
;

CREATE OR REPLACE FUNCTION public.can_see_field(_entity text, _field text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_roles text[];
begin
  v_tenant := public.get_user_tenant_id(auth.uid());

  -- Tenant override first, platform default second.
  select allowed_roles into v_roles
    from public.field_visibility_rules
   where entity = _entity and field_path = _field and tenant_id = v_tenant;
  if v_roles is null then
    select allowed_roles into v_roles
      from public.field_visibility_rules
     where entity = _entity and field_path = _field and tenant_id is null;
  end if;

  -- No rule means no restriction. Visibility rules exist to narrow the default, and a field nobody
  -- has written a rule for must not silently vanish.
  if v_roles is null then return true; end if;

  return exists (
    select 1 from public.user_roles ur
     where ur.user_id = auth.uid() and ur.role::text = any(v_roles)
  );
end $function$
;

CREATE OR REPLACE FUNCTION public.cancel_profile_change(p_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.profile_change_requests; v_is_staff boolean;
BEGIN
  SELECT * INTO r FROM public.profile_change_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'change request not found'; END IF;
  v_is_staff := public.is_tenant_staff(v_uid) AND r.tenant_id = public.get_user_tenant_id(v_uid);
  IF NOT (v_is_staff OR r.requested_by = v_uid) THEN
    RAISE EXCEPTION 'you may only cancel your own change request';
  END IF;
  IF r.status <> 'approved' OR r.applied_at IS NOT NULL OR r.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'only a queued (approved, not-yet-applied) change can be cancelled';
  END IF;
  IF r.effective_at IS NOT NULL AND r.effective_at <= now() THEN
    RAISE EXCEPTION 'the cooling-off window has closed; this change is being applied';
  END IF;

  UPDATE public.profile_change_requests
     SET status='cancelled', cancelled_at=now(), cancelled_by=v_uid,
         review_notes = COALESCE(review_notes,'') || CASE WHEN p_reason IS NOT NULL THEN ' | cancelled: '||p_reason ELSE ' | cancelled' END
   WHERE id=p_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'profile_change_cancelled', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));

  -- notify the counterparty (worker if staff cancelled; back to worker either way)
  PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request cancelled',
    format('Your queued %s change was cancelled%s.', replace(r.field_section,'_',' '),
           CASE WHEN v_is_staff AND v_uid <> r.requested_by THEN ' by an administrator' ELSE '' END), 'warning');
  RETURN jsonb_build_object('status','cancelled');
END; $function$
;

CREATE OR REPLACE FUNCTION public.claim_auditor_access()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _tid uuid;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;

  SELECT tenant_id INTO _tid
  FROM public.auditor_assignments
  WHERE auditor_user_id = _uid
    AND COALESCE(status, 'active') = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY assigned_at DESC NULLS LAST
  LIMIT 1;

  IF _tid IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.profiles (id, tenant_id, created_at, updated_at)
  VALUES (_uid, _tid, now(), now())
  ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, updated_at = now();

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'auditor')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN _tid;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_family_access()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := auth.uid(); _email text; _row public.family_portal_users%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  IF _email IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO _row FROM public.family_portal_users
  WHERE lower(email) = lower(_email) AND COALESCE(is_active, true) = true
    AND revoked_at IS NULL AND (user_id IS NULL OR user_id = _uid)
  ORDER BY created_at DESC NULLS LAST LIMIT 1;
  IF _row.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.family_portal_users
  SET user_id = _uid, verified_at = COALESCE(verified_at, now()), last_login = now()
  WHERE id = _row.id;
  INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'family')
  ON CONFLICT (user_id, role) DO NOTHING;
  RETURN _row.client_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.classification_config_key(_program text, _management_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case
    when lower(coalesce(_program,'')) in ('aged_care','agedcare','hcp','sah') then 'aged_care.sah'
    when lower(coalesce(_management_type,'')) = 'ndia_managed' then 'ndis.ndia_managed'
    when lower(coalesce(_management_type,'')) = 'self_managed' then 'ndis.self_managed'
    when lower(coalesce(_management_type,'')) = 'plan_managed' then 'ndis.plan_managed'
    else null   -- unknown NDIS management type -> caller must treat as PENDING, never guess a route
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.clear_ai_connection()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  -- Delete rather than deactivate: a disconnected connection should not leave the customer's
  -- credential sitting in our database.
  delete from public.tenant_ai_connections where tenant_id = v_tenant;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.client_record_for_caller(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare c record; v_tenant uuid; out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  select * into c from public.clients where id = _client_id and deleted_at is null;
  if c.id is null then return null; end if;
  if c.tenant_id <> v_tenant then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  out := jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'preferred_name', c.preferred_name,
    'date_of_birth', c.date_of_birth,
    'gender', c.gender,
    'segment', c.segment,
    'status', c.status,
    'primary_language', c.primary_language,
    'requires_interpreter', c.requires_interpreter,
    'support_coordination_level', c.support_coordination_level
  );

  -- Each restricted field is added only if the caller's role permits it. Omitted rather than nulled:
  -- a null would be indistinguishable from "not recorded", and a reader deserves to know the
  -- difference between absent data and withheld data.
  if public.can_see_field('clients','cultural_considerations') then
    out := out || jsonb_build_object('cultural_considerations', c.cultural_considerations);
  end if;
  if public.can_see_field('clients','atsi_status') then
    out := out || jsonb_build_object('atsi_status', c.atsi_status);
  end if;
  if public.can_see_field('clients','country_of_birth') then
    out := out || jsonb_build_object('country_of_birth', c.country_of_birth);
  end if;
  if public.can_see_field('clients','means_test_class') then
    out := out || jsonb_build_object('means_test_class', c.means_test_class);
  end if;

  -- So a caller can render "3 fields hidden by your role" rather than silently showing less.
  out := out || jsonb_build_object('_withheld', (
    select coalesce(jsonb_agg(f order by f), '[]'::jsonb)
      from unnest(array['cultural_considerations','atsi_status','country_of_birth','means_test_class']) f
     where not public.can_see_field('clients', f)
  ));

  return out;
end $function$
;

CREATE OR REPLACE FUNCTION public.clinical_source_rank(_source text)
 RETURNS smallint
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  -- A clinician's summary outranks a care plan, and a human typing outranks any extraction.
  -- Intake is a self-reported starting point and ranks lowest.
  select case _source
    when 'manual'          then 4::smallint
    when 'medical_summary' then 3::smallint
    when 'care_plan'       then 2::smallint
    when 'intake'          then 1::smallint
    else 0::smallint
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.complete_breach_assessment(_breach_id uuid, _is_eligible boolean, _reasons text, _serious_harm_factors text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid;
begin
  if coalesce(btrim(_reasons),'') = '' then
    raise exception 'record the reasoning — an assessment without reasons cannot be defended later'
      using errcode='22023';
  end if;
  select tenant_id into v_tenant from public.data_breach_assessments where id = _breach_id;
  if v_tenant is null then raise exception 'breach not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;

  update public.data_breach_assessments
     set assessment_completed_at = now(),
         assessed_by = auth.uid(),
         is_eligible_data_breach = _is_eligible,
         assessment_reasons = _reasons,
         serious_harm_factors = coalesce(_serious_harm_factors, serious_harm_factors),
         status = case when _is_eligible then 'eligible_notifying' else 'not_eligible' end
   where id = _breach_id;

  return case when _is_eligible then 'eligible_notifying' else 'not_eligible' end;
end $function$
;

CREATE OR REPLACE FUNCTION public.compute_fairness_metrics(_period_start date DEFAULT NULL::date, _period_end date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_start date := COALESCE(_period_start, date_trunc('month', current_date - interval '1 month')::date);
  v_end   date := COALESCE(_period_end, (date_trunc('month', current_date)::date - 1));
  t record;
  v_metric_id uuid;
  v_written int := 0; v_alerts int := 0;
  v_aff int; v_non int; v_baseline numeric; v_actual numeric; v_delta numeric; v_breach boolean;
  v_with_aff int; v_disclosed int; v_rate numeric;
BEGIN
  FOR t IN SELECT DISTINCT tenant_id FROM public.sc_recommendations
           WHERE created_at::date BETWEEN v_start AND v_end
  LOOP
    -- ── affiliated_selection_rate ──
    SELECT
      count(*) FILTER (WHERE public.is_provider_affiliated(r.participant_selected_provider_id)),
      count(*) FILTER (WHERE NOT public.is_provider_affiliated(r.participant_selected_provider_id)),
      avg(r.affiliated_options_count::numeric / NULLIF(jsonb_array_length(r.options), 0))
    INTO v_aff, v_non, v_baseline
    FROM public.sc_recommendations r
    WHERE r.tenant_id = t.tenant_id
      AND r.created_at::date BETWEEN v_start AND v_end
      AND r.affiliated_options_count > 0
      AND r.participant_selected_provider_id IS NOT NULL;

    IF COALESCE(v_aff,0) + COALESCE(v_non,0) > 0 THEN
      v_actual := v_aff::numeric / (v_aff + v_non);
      v_delta  := round((v_actual - COALESCE(v_baseline,0)) * 100, 2);
      -- Only a meaningful sample can breach.
      v_breach := (v_aff + v_non) >= 5 AND v_delta > 20;

      INSERT INTO public.fairness_metrics (
        tenant_id, entity_type, period_start, period_end, metric_name,
        affiliated_value, non_affiliated_value, market_baseline_value, delta_pct,
        alert_threshold, breached, sample_size_affiliated, sample_size_non_affiliated, computed_at)
      VALUES (
        t.tenant_id, 'support_coordination', v_start, v_end, 'affiliated_selection_rate',
        round(v_actual * 100, 2), round((1 - v_actual) * 100, 2), round(COALESCE(v_baseline,0) * 100, 2),
        v_delta, 20, v_breach, v_aff, v_non, now())
      RETURNING id INTO v_metric_id;
      v_written := v_written + 1;

      IF v_breach THEN
        INSERT INTO public.fairness_alerts (tenant_id, metric_id, alert_severity, alert_message)
        VALUES (t.tenant_id, v_metric_id, 'high',
          'Participants chose a related provider in ' || round(v_actual*100) || '% of coordinated choices, '
          || v_delta || ' points above the ' || round(COALESCE(v_baseline,0)*100)
          || '% expected from the mix of options offered (' || (v_aff + v_non)
          || ' recorded choices). Review whether options are being presented even-handedly.');
        v_alerts := v_alerts + 1;
      END IF;
    END IF;

    -- ── disclosure_compliance ──
    SELECT count(*), count(*) FILTER (WHERE r.disclosure_shown)
    INTO v_with_aff, v_disclosed
    FROM public.sc_recommendations r
    WHERE r.tenant_id = t.tenant_id
      AND r.created_at::date BETWEEN v_start AND v_end
      AND r.affiliated_options_count > 0;

    IF COALESCE(v_with_aff,0) > 0 THEN
      v_rate := v_disclosed::numeric / v_with_aff;
      v_breach := v_rate < 1;

      INSERT INTO public.fairness_metrics (
        tenant_id, entity_type, period_start, period_end, metric_name,
        affiliated_value, non_affiliated_value, market_baseline_value, delta_pct,
        alert_threshold, breached, sample_size_affiliated, sample_size_non_affiliated, computed_at)
      VALUES (
        t.tenant_id, 'support_coordination', v_start, v_end, 'disclosure_compliance',
        round(v_rate * 100, 2), NULL, 100, round((v_rate - 1) * 100, 2),
        100, v_breach, v_disclosed, v_with_aff - v_disclosed, now())
      RETURNING id INTO v_metric_id;
      v_written := v_written + 1;

      IF v_breach THEN
        INSERT INTO public.fairness_alerts (tenant_id, metric_id, alert_severity, alert_message)
        VALUES (t.tenant_id, v_metric_id, 'critical',
          (v_with_aff - v_disclosed) || ' of ' || v_with_aff
          || ' recommendations that included a related provider were made without showing the '
          || 'conflict-of-interest disclosure. Every one is a reportable compliance gap.');
        v_alerts := v_alerts + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('period_start', v_start, 'period_end', v_end,
                            'metrics_written', v_written, 'alerts_raised', v_alerts, 'run_at', now());
END;
$function$
;

CREATE OR REPLACE FUNCTION public.compute_intake_completeness(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  _client record;
  _missing text[] := ARRAY[]::text[];
  _passed int := 0;
  _total int := 8;
  _has_contact boolean; _has_plan boolean; _has_goal boolean;
  _has_bucket boolean; _has_ledger boolean; _has_agreement boolean; _has_consent boolean;
  _duplicate_count int;
  _caller_tenant uuid;
  _k text;
BEGIN
  SELECT * INTO _client FROM public.clients WHERE id = _client_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['client_not_found'], 'can_activate', false);
  END IF;

  _caller_tenant := public.get_user_tenant_id(auth.uid());
  IF _caller_tenant IS NULL OR _caller_tenant <> _client.tenant_id THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['access_denied'], 'can_activate', false);
  END IF;

  IF _client.name IS NOT NULL AND length(trim(_client.name)) > 0
     AND _client.date_of_birth IS NOT NULL
     AND _client.ndis_number_enc IS NOT NULL THEN
    _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'identity_incomplete'); END IF;

  IF _client.ndis_number_enc IS NULL THEN
    _duplicate_count := 0;
  ELSE
    _k := public._pii_key();
    SELECT COUNT(*) INTO _duplicate_count FROM public.clients c2
    WHERE c2.tenant_id = _client.tenant_id AND c2.id != _client_id AND c2.deleted_at IS NULL
      AND c2.status IN ('draft', 'pending', 'active')
      AND c2.ndis_number_enc IS NOT NULL
      AND pgp_sym_decrypt(c2.ndis_number_enc, _k) = pgp_sym_decrypt(_client.ndis_number_enc, _k);
  END IF;
  IF _duplicate_count = 0 THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'duplicate_ndis_number'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_contacts WHERE client_id = _client_id AND is_primary = true) INTO _has_contact;
  IF _has_contact THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_primary_contact'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.care_plans
    WHERE client_id = _client_id
      AND extraction_status IN ('extracted', 'confirmed')
      AND COALESCE(extraction_confidence, 0) >= 0.8) INTO _has_plan;
  IF _has_plan THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'care_plan_not_extracted_or_low_confidence'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.care_plan_goals g
    JOIN public.care_plans p ON p.id = g.care_plan_id
    WHERE p.client_id = _client_id) INTO _has_goal;
  IF _has_goal THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_care_plan_goal'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.funding_buckets fb
    WHERE fb.client_id = _client_id AND COALESCE(fb.allocated_amount, 0) > 0) INTO _has_bucket;
  SELECT EXISTS(SELECT 1 FROM public.budget_ledger bl
    WHERE bl.client_id = _client_id AND bl.entry_type = 'allocation') INTO _has_ledger;
  IF _has_bucket AND _has_ledger THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'budget_not_allocated'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_documents
    WHERE client_id = _client_id
      AND document_type = 'service_agreement'
      AND status = 'signed') INTO _has_agreement;
  IF _has_agreement THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'service_agreement_not_signed'); END IF;

  -- CHANGED: was "any un-revoked consent row", which a referrer's attestation satisfied. Activation
  -- now requires consent the participant or their nominee gave directly.
  _has_consent := public.has_participant_consent(_client_id);
  IF _has_consent THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'no_active_participant_consent'); END IF;

  RETURN jsonb_build_object(
    'score', round((_passed::numeric / _total) * 100),
    'passed', _passed, 'total', _total,
    'missing', _missing,
    'can_activate', _passed = _total
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.convert_submission_to_client(_submission_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.get_user_tenant_id(v_uid);
  v_sub      public.form_submissions;
  v_name     text;
  v_segment  text;
  v_client   uuid;
  v_consent  text;
  v_dob      date;
  v_cond     text;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR NOT public.is_tenant_staff(v_uid) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = _submission_id;
  IF v_sub.id IS NULL THEN RAISE EXCEPTION 'submission not found'; END IF;
  IF v_sub.form_type NOT IN ('ndis_intake','participant_referral') THEN
    RAISE EXCEPTION 'not a participant intake';
  END IF;

  v_name := COALESCE(
    NULLIF(btrim(v_sub.payload->>'name'), ''),
    NULLIF(btrim(concat_ws(' ', v_sub.payload->>'first_name', v_sub.payload->>'last_name')), ''),
    NULLIF(btrim(v_sub.payload->>'participant_name'), ''),
    'Unnamed participant'
  );

  v_segment := lower(btrim(coalesce(v_sub.payload->>'segment', '')));
  IF v_segment NOT IN ('ndis', 'aged_care') THEN
    IF v_sub.form_type = 'ndis_intake' THEN
      v_segment := 'ndis';
    ELSIF lower(concat_ws(' ',
            v_sub.payload->>'plan_type', v_sub.payload->>'primary_service',
            v_sub.payload->>'support_needs', v_sub.payload->>'description', v_sub.payload->>'note'))
          ~ '(aged care|home care package|\mhcp\M|support at home|my aged care|\mchsp\M)' THEN
      v_segment := 'aged_care';
    ELSE
      v_segment := 'ndis';
    END IF;
  END IF;

  -- A malformed date must not fail the whole conversion; the operator can correct it afterwards.
  BEGIN
    v_dob := NULLIF(btrim(v_sub.payload->>'date_of_birth'), '')::date;
  EXCEPTION WHEN OTHERS THEN v_dob := NULL;
  END;

  INSERT INTO public.clients (
    tenant_id, name, email, phone, segment, status,
    date_of_birth, gender, country_of_birth, cultural_considerations,
    atsi_status, requires_interpreter, preferred_name
  )
  VALUES (
    v_tenant, v_name,
    NULLIF(btrim(v_sub.payload->>'email'), ''),
    NULLIF(btrim(v_sub.payload->>'phone'), ''),
    v_segment, 'active',
    v_dob,
    NULLIF(btrim(v_sub.payload->>'gender'), ''),
    NULLIF(btrim(v_sub.payload->>'country_of_birth'), ''),
    NULLIF(btrim(v_sub.payload->>'cultural_considerations'), ''),
    public.map_atsi_status(v_sub.payload->>'atsi_status'),
    lower(btrim(coalesce(v_sub.payload->>'requires_interpreter',''))) IN ('yes','true','on','1'),
    NULLIF(btrim(v_sub.payload->>'preferred_name'), '')
  )
  RETURNING id INTO v_client;

  -- Conditions arrive as one free-text answer. Recorded as a single self-reported condition rather
  -- than split on punctuation — guessing where one condition ends and the next begins would invent
  -- clinical facts. It ranks lowest, so a medical summary or a clinician later supersedes it.
  v_cond := NULLIF(btrim(coalesce(v_sub.payload->>'conditions', '')), '');
  IF v_cond IS NOT NULL THEN
    INSERT INTO public.client_conditions (
      tenant_id, client_id, condition, status, source, source_document_id, recorded_by)
    VALUES (v_tenant, v_client, left(v_cond, 500), 'suspected', 'intake', _submission_id, v_uid)
    ON CONFLICT DO NOTHING;
  END IF;

  v_consent := lower(btrim(coalesce(v_sub.payload->>'consent', '')));
  IF v_consent IN ('true','yes','on','1') THEN
    INSERT INTO public.client_consents (
      tenant_id, client_id, consent_type, scope, share_with_kind, share_with_name,
      purpose, granted_by, granted_at, source, evidence_ref
    ) VALUES (
      v_tenant, v_client, 'share_information',
      ARRAY['personal_details','health_information'],
      'provider', NULLIF(btrim(v_sub.payload->>'referrer_organisation'), ''),
      'Referral intake. The REFERRER attested that they obtained the participant''s consent — this '
      || 'is not consent recorded directly with the participant, and does not satisfy the activation gate.',
      v_uid, coalesce(v_sub.created_at, now()), 'referral_attestation', _submission_id::text
    );
  END IF;

  UPDATE public.form_submissions SET status = 'approved', updated_at = now() WHERE id = _submission_id;

  BEGIN
    INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    VALUES (v_sub.tenant_id, _submission_id, 'converted_to_client', COALESCE(v_uid::text, 'staff'),
            jsonb_build_object('client_id', v_client, 'segment', v_segment,
                               'referral_consent_attested', v_consent IN ('true','yes','on','1'),
                               'dob_captured', v_dob IS NOT NULL,
                               'condition_captured', v_cond IS NOT NULL));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.convert_submission_to_incident(_submission_id uuid, _client_id uuid, _incident_type text, _severity text DEFAULT 'medium'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_sub public.form_submissions; v_id uuid; v_desc text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;

  select * into v_sub from public.form_submissions where id = _submission_id;
  if v_sub.id is null then raise exception 'submission not found'; end if;
  if v_sub.tenant_id is not null and v_sub.tenant_id <> v_tenant then raise exception 'not_authorised'; end if;

  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client_id % is not in your tenant', _client_id;
  end if;

  if exists (select 1 from public.incidents where source_submission_id = _submission_id) then
    select id into v_id from public.incidents where source_submission_id = _submission_id;
    return v_id;   -- idempotent
  end if;

  v_desc := coalesce(
    nullif(btrim(v_sub.payload->>'description'), ''),
    nullif(btrim(v_sub.payload->>'details'), ''),
    nullif(btrim(v_sub.payload->>'note'), ''),
    'Incident reported via the public form (no description provided).');

  insert into public.incidents
    (tenant_id, client_id, incident_type, severity, description, reported_at, requires_review,
     source, source_submission_id)
  values
    (v_tenant, _client_id, _incident_type, _severity, v_desc,
     coalesce(v_sub.created_at, now()), true, 'public_form', _submission_id)
  returning id into v_id;

  update public.form_submissions set status = 'approved', updated_at = now() where id = _submission_id;

  begin
    insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    values (coalesce(v_sub.tenant_id, v_tenant), _submission_id, 'converted_to_incident',
            coalesce(v_uid::text,'staff'), jsonb_build_object('incident_id', v_id, 'client_id', _client_id));
  exception when others then null;
  end;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'submission_converted_to_incident', 'incident', v_id,
          jsonb_build_object('submission_id', _submission_id, 'client_id', _client_id,
                             'incident_type', _incident_type, 'severity', _severity));
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.create_api_client(_name text, _scopes text[] DEFAULT '{roster:read,claims:read}'::text[], _sandbox boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'extensions'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(v_uid);
  v_client_id text := 'pc_' || replace(gen_random_uuid()::text, '-', '');
  v_secret text := 'sk_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_allowed text[] := array['roster:read','claims:read','participants:read','bookings:write','provider:read'];
  s text;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'only admins can create API clients' using errcode = '42501';
  end if;
  foreach s in array _scopes loop
    if not (s = any(v_allowed)) then
      raise exception 'unknown scope %', s;
    end if;
  end loop;

  insert into public.api_clients (tenant_id, name, client_id, secret_hash, scopes, is_sandbox, created_by)
  values (v_tenant, _name, v_client_id, crypt(v_secret, gen_salt('bf')), _scopes, _sandbox, v_uid);

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'api_client_created', 'api_clients', null,
            jsonb_build_object('client_id', v_client_id, 'scopes', _scopes, 'sandbox', _sandbox));
  exception when others then null;
  end;

  -- The secret appears ONCE, here. Only its hash is stored.
  return jsonb_build_object('client_id', v_client_id, 'client_secret', v_secret,
                            'scopes', _scopes, 'sandbox', _sandbox);
end $function$
;

CREATE OR REPLACE FUNCTION public.create_billing_run(_type text, _from date, _to date, _notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public._billing_staff_tenant(); v_id uuid; v_items int; v_clients int; v_value numeric;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null then raise exception 'not_authorised'; end if;
  if _type not in ('ndia_claim','plan_managed_invoices','self_managed_invoices','aged_care_statements') then raise exception 'invalid_run_type'; end if;
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  if _to > current_date then raise exception 'period_in_future'; end if;

  -- one run per tenant at a time, so two people can't batch the same items
  perform pg_advisory_xact_lock(hashtext('billing_run:' || v_tenant::text));
  create temporary table if not exists _br_candidates (kind text, ref_id uuid, client_id uuid, amount numeric) on commit drop;
  delete from _br_candidates;
  insert into _br_candidates select * from public._billing_run_candidates(v_tenant, _type, _from, _to);
  select count(*), count(distinct client_id), coalesce(sum(amount), 0) into v_items, v_clients, v_value from _br_candidates;
  if v_items = 0 then raise exception 'nothing_to_bill'; end if;

  insert into public.billing_runs (tenant_id, run_type, period_from, period_to, item_count, client_count, value, notes, created_by)
  values (v_tenant, _type, _from, _to, v_items, v_clients, v_value, nullif(btrim(_notes), ''), auth.uid())
  returning id into v_id;
  insert into public.billing_run_items (run_id, tenant_id, kind, ref_id, client_id, amount)
  select v_id, v_tenant, kind, ref_id, client_id, amount from _br_candidates;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'billing_run_created', 'billing_run', v_id,
          jsonb_build_object('type', _type, 'from', _from, 'to', _to, 'items', v_items, 'value', v_value));
  return jsonb_build_object('id', v_id, 'items', v_items, 'clients', v_clients, 'value', v_value);
end; $function$
;

CREATE OR REPLACE FUNCTION public.create_pm_invoice_intake(_entity_id uuid, _source text DEFAULT 'upload'::text, _file_path text DEFAULT NULL::text, _file_mime text DEFAULT NULL::text, _file_size_bytes integer DEFAULT NULL::integer, _participant_id uuid DEFAULT NULL::uuid, _sender_email text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_tenant uuid; v_id uuid;
begin
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity'
      using errcode = '42501';
  end if;

  select tenant_id into v_tenant from public.business_entities where id = _entity_id;

  insert into public.pm_invoice_intake
    (tenant_id, entity_id, participant_id, source, file_bucket, file_path,
     file_mime, file_size_bytes, sender_email, created_by)
  values
    (v_tenant, _entity_id, _participant_id, coalesce(_source,'upload'),
     case when _file_path is null then null else 'pm-invoices' end, _file_path,
     _file_mime, _file_size_bytes, _sender_email, auth.uid())
  returning id into v_id;

  -- Record the object as awaiting a verdict so a configured scanner picks it up and the
  -- storage read policy has a row to consult.
  if _file_path is not null then
    insert into public.upload_scans (bucket, path, tenant_id, declared_type, size_bytes, scan_status)
    values ('pm-invoices', _file_path, v_tenant, _file_mime, _file_size_bytes, 'pending')
    on conflict do nothing;
  end if;

  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.create_tenant_group(_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if coalesce(btrim(_name),'') = '' then raise exception 'a group needs a name' using errcode='22023'; end if;

  insert into public.tenant_groups (name, owner_tenant_id, created_by)
  values (btrim(_name), v_tenant, v_uid) returning id into v_id;

  -- The owner joins its own group without an invite: it is consenting by creating it.
  insert into public.tenant_group_members (group_id, tenant_id, status, invited_by, responded_by, responded_at)
  values (v_id, v_tenant, 'active', v_uid, v_uid, now())
  on conflict do nothing;

  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.cutover_tenant_to_award(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_unconfirmed int; v_award int; v_legacy int; v_unverified text;
BEGIN
  IF NOT (public.is_tenant_staff(v_uid) AND p_tenant = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may cut this organisation over to award rates';
  END IF;

  SELECT count(*) INTO v_unconfirmed
    FROM public.employees e
   WHERE e.tenant_id = p_tenant AND e.is_active = true
     AND NOT EXISTS (SELECT 1 FROM public.schads_worker_mapping m
                      WHERE m.employee_id = e.id AND m.status = 'confirmed');
  IF v_unconfirmed > 0 THEN
    RAISE EXCEPTION '% active worker(s) have no confirmed classification — confirm all before cutover', v_unconfirmed;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.schads_worker_mapping m
     WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
       AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
         WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
           AND r.stream = m.stream AND r.employment_type = m.employment_type
           AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point)
  ) THEN
    RAISE EXCEPTION 'a confirmed classification has no matching award rate — re-check before cutover';
  END IF;

  -- Verification gate: every confirmed worker's award rate must be verified against the pay guide.
  SELECT string_agg(DISTINCT m.stream, ', ') INTO v_unverified
    FROM public.schads_worker_mapping m
   WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
     AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
         AND r.verified_at IS NOT NULL);
  IF v_unverified IS NOT NULL THEN
    RAISE EXCEPTION 'award rates for stream(s) [%] are not verified against the current Fair Work pay guide — verify before cutover', v_unverified;
  END IF;

  UPDATE public.schads_pay_rates SET is_active = true, updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'award_default' AND is_active = false;
  GET DIAGNOSTICS v_award = ROW_COUNT;

  UPDATE public.schads_pay_rates SET is_active = false, superseded_at = now(), updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'legacy' AND is_active = true;
  GET DIAGNOSTICS v_legacy = ROW_COUNT;

  IF v_award = 0 THEN
    RAISE EXCEPTION 'no dormant award rates to activate for this organisation — is it already cut over?';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (p_tenant, v_uid, 'schads_award_cutover', 'tenant', p_tenant,
            jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy));
  RETURN jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy);
END; $function$
;

CREATE OR REPLACE FUNCTION public.decide_service_change_request(_request_id uuid, _approve boolean, _notes text DEFAULT NULL::text, _override_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  r public.service_change_requests;
  v_gates jsonb; v_can boolean; v_is_admin boolean;
begin
  select * into r from public.service_change_requests where id = _request_id;
  if r.id is null then raise exception 'request not found' using errcode='42704'; end if;
  if r.tenant_id <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if r.status in ('approved','declined','withdrawn','implemented') then
    raise exception 'this request was already %', r.status using errcode='22023';
  end if;
  if not (public.has_role(auth.uid(),'manager') or public.has_role(auth.uid(),'company_admin')
          or public.has_role(auth.uid(),'platform_admin')) then
    raise exception 'only a manager or administrator can decide a change request' using errcode='42501';
  end if;

  v_gates := public.evaluate_change_request_gates(_request_id);
  v_can := (v_gates->>'can_approve')::boolean;
  v_is_admin := public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin');

  if _approve and not v_can then
    -- Declining is always allowed; approving past a failed gate is not, unless someone with the
    -- authority writes down why. A warning here would just be a decision nobody made.
    if coalesce(btrim(_override_reason),'') = '' then
      raise exception 'cannot approve: %', array_to_string(
        array(select jsonb_array_elements_text(v_gates->'reasons')), ' ')
        using errcode = '22023';
    end if;
    if not v_is_admin then
      raise exception 'only a company administrator can approve a change that fails the consent or funding check'
        using errcode = '42501';
    end if;
  end if;

  update public.service_change_requests
     set status = case when _approve then 'approved' else 'declined' end,
         gate_snapshot = v_gates,
         consent_ok = (v_gates->>'consent_ok')::boolean,
         budget_ok = (v_gates->>'budget_ok')::boolean,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_notes = _notes,
         override_reason = case when _approve and not v_can then btrim(_override_reason) else null end
   where id = _request_id;

  -- Keep the approval engine in step when one is running.
  if r.approval_instance_id is not null then
    begin
      perform public.close_approval_for_entity(
        'service_change_request', _request_id,
        case when _approve then 'approved' else 'rejected' end);
    exception when others then
      raise warning 'could not sync approval instance for %: %', _request_id, sqlerrm;
    end;
  end if;

  return v_gates;
end $function$
;

CREATE OR REPLACE FUNCTION public.decrypt_client_pii(_client_id uuid)
 RETURNS TABLE(ndis_number text, aged_care_number text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  k text;
  r record;
  _uid uuid := auth.uid();
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  -- Role gate: PII decryption is a privileged action, not a default for every
  -- authenticated tenant member.
  IF NOT (
        public.has_role(_uid, 'company_admin'::app_role)
     OR public.has_role(_uid, 'platform_admin'::app_role)
     OR public.has_role(_uid, 'manager'::app_role)
  ) THEN
    RETURN;
  END IF;

  SELECT c.tenant_id, c.ndis_number_enc, c.aged_care_number_enc
  INTO r
  FROM public.clients c
  WHERE c.id = _client_id;

  IF NOT FOUND THEN RETURN; END IF;

  -- Fail closed on tenant.
  IF _caller_tenant IS NULL OR r.tenant_id IS DISTINCT FROM _caller_tenant THEN
    RETURN;
  END IF;

  -- Log the PII access before returning plaintext.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (_caller_tenant, _uid, 'client_pii_decrypt', 'clients',
          jsonb_build_object('client_id', _client_id));

  k := public._pii_key();

  RETURN QUERY SELECT
    CASE WHEN r.ndis_number_enc      IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc,      k) END,
    CASE WHEN r.aged_care_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.aged_care_number_enc, k) END;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.decrypt_clients_ndis(_client_ids uuid[])
 RETURNS TABLE(client_id uuid, ndis_number text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); k text;
begin
  if v_tenant is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)
                             or public.has_role(v_uid, 'manager'::app_role)) then
    return;
  end if;
  k := public._pii_key();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  select v_tenant, v_uid, 'client_pii_decrypt', 'clients', c.id, jsonb_build_object('via', 'decrypt_clients_ndis')
    from public.clients c where c.id = any(_client_ids) and c.tenant_id = v_tenant;
  return query
  -- Normalised, so a number stored with spaces (before the write trigger stripped them) exports
  -- cleanly; a stored value that isn't a valid NDIS number comes back NULL and blocks the export.
  select c.id, case when c.ndis_number_enc is not null then public.normalize_ndis(pgp_sym_decrypt(c.ndis_number_enc, k)) end
    from public.clients c where c.id = any(_client_ids) and c.tenant_id = v_tenant;
end; $function$
;

CREATE OR REPLACE FUNCTION public.disengage_subcontractor(_participant_id uuid, _entity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_client public.clients;
  v_provider_id uuid;
  v_ended text[] := ARRAY[]::text[];
  v_is_participant boolean;
  v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_client.id IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  SELECT provider_id INTO v_provider_id FROM public.business_entities WHERE id = _entity_id;
  -- (v_provider_id may be NULL for a PM/SC entity; that's fine.)

  -- Authorised = the participant themselves, or umbrella staff in the participant's tenant.
  v_is_participant := (v_client.user_id = v_uid);
  v_is_staff := (public.get_user_tenant_id(v_uid) = v_client.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
         OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_participant OR v_is_staff) THEN RAISE EXCEPTION 'not_authorised'; END IF;

  -- Model B — PM/SC engagement.
  UPDATE public.participant_engagements
     SET status = 'ended', ended_at = now()
   WHERE participant_id = _participant_id AND entity_id = _entity_id AND status = 'active';
  IF FOUND THEN v_ended := array_append(v_ended, 'engagement'); END IF;

  -- Model A — provider allocation (only if this entity is a delivery provider).
  IF v_provider_id IS NOT NULL THEN
    UPDATE ndis.provider_allocations
       SET status = 'ended', ended_at = now()
     WHERE participant_id = _participant_id AND provider_id = v_provider_id AND status = 'active';
    IF FOUND THEN v_ended := array_append(v_ended, 'allocation'); END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_client.tenant_id, v_uid, 'subcontractor_disengaged', 'clients',
    jsonb_build_object('participant_id', _participant_id, 'entity_id', _entity_id,
                       'ended', v_ended, 'by_participant', v_is_participant));

  RETURN jsonb_build_object('ended', v_ended);
END; $function$
;

CREATE OR REPLACE FUNCTION public.enable_upload_enforcement(_bucket text, _force boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_unscanned int; v_public boolean;
begin
  if not public.has_role(auth.uid(),'platform_admin') then
    raise exception 'only a platform administrator can change quarantine enforcement'
      using errcode='42501';
  end if;
  if not exists (select 1 from public.upload_scan_policy where bucket = _bucket) then
    raise exception 'bucket % is not tracked', _bucket using errcode='42704';
  end if;

  select b.public into v_public from storage.buckets b where b.id = _bucket;
  if coalesce(v_public,false) then
    raise exception
      'bucket % is PUBLIC — objects are served by CDN without RLS, so a read gate cannot bind. Make the bucket private first, or rely on infected-object removal.',
      _bucket using errcode='22023';
  end if;

  -- Enforcing with an unconfigured scanner makes every new upload unreadable: the adapter returns
  -- 'unconfigured', scan-upload maps that to 'error', and the gate refuses anything but 'clean'.
  if not _force and not public.scanner_is_working(_bucket) then
    raise exception
      'refusing to enforce on %: no real AV verdict recorded in the last 30 days, so every new upload would be stranded as unreadable. Set AV_PROVIDER (and its credentials), upload one file, then retry.',
      _bucket using errcode='22023';
  end if;

  select count(*) into v_unscanned
    from storage.objects o
    left join public.upload_scans s on s.bucket=o.bucket_id and s.path=o.name
   where o.bucket_id = _bucket and s.bucket is null;

  -- Grandfather everything that exists right now, so switching on cannot orphan a working file.
  update public.upload_scan_policy
     set mode = 'enforce', enforce_from = now(), updated_at = now()
   where bucket = _bucket;

  return format('enforcing on %s; %s pre-existing object(s) grandfathered', _bucket, v_unscanned);
end $function$
;

CREATE OR REPLACE FUNCTION public.enforce_demo_requests_rate_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  recent_hour int;
  recent_day  int;
BEGIN
  IF NEW.email IS NULL OR NEW.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'demo_requests: invalid email' USING ERRCODE = '22000';
  END IF;
  IF NEW.name IS NULL OR length(trim(NEW.name)) < 2 THEN
    RAISE EXCEPTION 'demo_requests: invalid name' USING ERRCODE = '22000';
  END IF;
  IF NEW.message IS NOT NULL AND length(NEW.message) > 4096 THEN
    RAISE EXCEPTION 'demo_requests: message too long' USING ERRCODE = '22000';
  END IF;

  SELECT COUNT(*) INTO recent_hour
  FROM public.demo_requests
  WHERE lower(email) = lower(NEW.email)
    AND created_at > now() - interval '1 hour';
  IF recent_hour >= 5 THEN
    RAISE EXCEPTION 'demo_requests: too many submissions for this email (hour)'
      USING ERRCODE = '22000';
  END IF;

  SELECT COUNT(*) INTO recent_day
  FROM public.demo_requests
  WHERE lower(email) = lower(NEW.email)
    AND created_at > now() - interval '24 hours';
  IF recent_day >= 30 THEN
    RAISE EXCEPTION 'demo_requests: too many submissions for this email (day)'
      USING ERRCODE = '22000';
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.enforce_invoice_source_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Manual invoices: no source row. Normalise to an explicit 'manual' marker.
  IF NEW.source_type IS NULL OR length(trim(NEW.source_type)) = 0 THEN
    NEW.source_type := 'manual';
  END IF;

  -- Derived invoices must carry the id of the row they were generated from.
  IF NEW.source_type <> 'manual' AND NEW.source_id IS NULL THEN
    RAISE EXCEPTION 'INVOICE_SOURCE_REQUIRED: source_id must be set for % invoices', NEW.source_type
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.ensure_pm_invoice_review(_invoice_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid; v_participant uuid; v_entity uuid; v_provider uuid;
  v_affiliated boolean; v_id uuid;
begin
  select id into v_id from public.pm_invoice_reviews where invoice_id = _invoice_id;
  if v_id is not null then return v_id; end if;

  select i.tenant_id into v_tenant from public.invoices i where i.id = _invoice_id;
  if v_tenant is null then return null; end if;

  v_participant := public.resolve_invoice_participant(_invoice_id);
  if v_participant is null then return null; end if;

  -- Only plan-managed participants have a review step; agency- and self-managed do not.
  select pe.entity_id into v_entity
  from public.participant_engagements pe
  where pe.participant_id = v_participant and pe.service_kind = 'pm' and pe.status = 'active'
  limit 1;
  if v_entity is null then return null; end if;

  v_provider := public.resolve_invoice_provider(_invoice_id);
  v_affiliated := coalesce(public.is_provider_affiliated(v_provider), false);

  insert into public.pm_invoice_reviews
    (tenant_id, invoice_id, participant_id, entity_id, provider_id, provider_affiliated)
  values (v_tenant, _invoice_id, v_participant, v_entity, v_provider, v_affiliated)
  on conflict (invoice_id) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.pm_invoice_reviews where invoice_id = _invoice_id;
  end if;
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.ensure_provider_link(_entity_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE v_type text; v_pid uuid; v_name text; v_abn text;
BEGIN
  SELECT entity_type, provider_id, legal_name, abn
    INTO v_type, v_pid, v_name, v_abn
    FROM public.business_entities WHERE id = _entity_id;
  IF v_type IS NULL THEN RETURN NULL; END IF;          -- entity not found
  IF v_type <> 'provider' THEN RETURN NULL; END IF;    -- only provider entities get an ndis.providers row

  -- Create the ndis.providers record once, then pin it on the business entity.
  IF v_pid IS NULL THEN
    INSERT INTO ndis.providers (entity_name, abn, supplier_type, kind, status)
    VALUES (v_name, NULLIF(v_abn, ''), 'organisation', 'subcontractor', 'active')
    RETURNING id INTO v_pid;
    UPDATE public.business_entities SET provider_id = v_pid, updated_at = now() WHERE id = _entity_id;
  END IF;

  -- Link owner/admin members as provider users (idempotent via the unique (user_id, provider_id)).
  INSERT INTO ndis.provider_users (user_id, provider_id, role)
  SELECT m.user_id, v_pid, 'owner'
  FROM public.business_entity_members m
  WHERE m.entity_id = _entity_id AND m.active AND m.role IN ('owner','admin')
    AND NOT EXISTS (
      SELECT 1 FROM ndis.provider_users pu
      WHERE pu.user_id = m.user_id AND pu.provider_id = v_pid
    );

  RETURN v_pid;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.escalate_regulatory_deadlines()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  rec record; mgr record;
  v_lead interval; v_threshold text; v_soon int := 0; v_over int := 0;
BEGIN
  FOR rec IN
    SELECT rn.id, rn.tenant_id, rn.regulator, rn.program, rn.priority, rn.status, rn.due_at,
           c.name AS client_name
    FROM public.regulatory_notifications rn
    LEFT JOIN public.clients c ON c.id = rn.client_id
    WHERE rn.status IN ('pending','overdue') AND rn.due_at IS NOT NULL
  LOOP
    -- Lead time scales with urgency: priority-1 (24h statutory clock) escalates 6h out;
    -- priority-2 (7/30-day) escalates 2 days out.
    v_lead := CASE WHEN rec.priority = 1 THEN interval '6 hours' ELSE interval '2 days' END;

    IF now() >= rec.due_at THEN
      v_threshold := 'overdue';
      IF rec.status <> 'overdue' THEN
        UPDATE public.regulatory_notifications SET status='overdue', updated_at=now() WHERE id=rec.id;
      END IF;
    ELSIF now() >= rec.due_at - v_lead THEN
      v_threshold := 'due_soon';
    ELSE
      CONTINUE;  -- deadline not yet within the escalation window
    END IF;

    IF EXISTS (SELECT 1 FROM public.regulatory_escalation_log
               WHERE notification_id=rec.id AND threshold=v_threshold) THEN
      CONTINUE;
    END IF;

    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, mgr.user_id,
        CASE WHEN v_threshold='overdue' THEN 'Regulatory report OVERDUE' ELSE 'Regulatory report due soon' END,
        'The '||upper(rec.regulator)||' report'||COALESCE(' for '||rec.client_name, '')||
          CASE WHEN v_threshold='overdue'
               THEN ' was due '||to_char(rec.due_at,'DD Mon HH24:MI')||' and has NOT been lodged. Lodge it immediately.'
               ELSE ' is due '||to_char(rec.due_at,'DD Mon HH24:MI')||'. Lodge it before the statutory deadline.' END,
        CASE WHEN v_threshold='overdue' THEN 'error' ELSE 'warning' END,
        false, '/regulatory-notifications');
    END LOOP;

    INSERT INTO public.regulatory_escalation_log (tenant_id, notification_id, threshold)
      VALUES (rec.tenant_id, rec.id, v_threshold);
    IF v_threshold='overdue' THEN v_over := v_over + 1; ELSE v_soon := v_soon + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object('due_soon', v_soon, 'overdue', v_over, 'run_at', now());
END; $function$
;

CREATE OR REPLACE FUNCTION public.expire_stale_shift_offers()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_expired int := 0; v_escalated int := 0;
  r record; s record;
begin
  -- Expire past-deadline offers, and legacy no-deadline offers after 7 days.
  with expired as (
    update public.shift_offers
    set status = 'expired', responded_at = now()
    where status = 'pending'
      and (expires_at <= now() or (expires_at is null and offered_at < now() - interval '7 days'))
    returning shift_id, tenant_id, offered_by
  )
  select count(*) into v_expired from expired;

  -- Any still-open shift now left with zero pending offers gets escalated once.
  for r in
    select distinct o.shift_id, o.tenant_id,
           (select o2.offered_by from public.shift_offers o2
             where o2.shift_id = o.shift_id order by o2.offered_at desc limit 1) as offered_by
    from public.shift_offers o
    where o.status = 'expired' and o.responded_at > now() - interval '2 hours'
      and not exists (select 1 from public.shift_offers p
                      where p.shift_id = o.shift_id and p.status = 'pending')
  loop
    select * into s from public.client_shifts where id = r.shift_id;
    continue when s.id is null or s.employee_id is not null or s.status in ('cancelled','completed');
    if public._raise_shift_alert(r.tenant_id, s.id, s.client_id, null,
         'offers_expired_unfilled', 'high', 'Shift offers expired — still unfilled',
         format('All offers for the shift on %s expired unanswered. Broadcast again or arrange cover.', s.shift_date)) then
      perform public._so_notify(r.tenant_id, r.offered_by, 'Shift offers expired — still unfilled',
        format('All offers for the shift on %s expired unanswered.', to_char(s.shift_date, 'FMDay DD Mon')),
        'error', '/client-management');
      v_escalated := v_escalated + 1;
    end if;
  end loop;

  return jsonb_build_object('expired', v_expired, 'escalated', v_escalated);
end; $function$
;

CREATE OR REPLACE FUNCTION public.file_belongs_to_my_tenant(_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage', 'pg_catalog'
AS $function$
DECLARE v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_segs text[];
BEGIN
  IF v_tenant IS NULL OR _name IS NULL THEN RETURN false; END IF;
  v_segs := storage.foldername(_name);

  -- employee-docs subtree is worker-scoped: {tenant}/employee-docs/{employee_id}/...
  IF v_segs[2] = 'employee-docs' THEN
    RETURN v_segs[1] = v_tenant::text
       AND (public.is_tenant_staff(auth.uid()) OR v_segs[3] = public.my_employee_id()::text);
  END IF;

  IF v_segs[1] = v_tenant::text OR v_segs[2] = v_tenant::text THEN RETURN true; END IF;
  -- agreements/{entityId}-{timestamp}.pdf → allow if that business entity belongs to my tenant
  IF v_segs[1] = 'agreements' AND EXISTS (
       SELECT 1 FROM public.business_entities be
        WHERE be.tenant_id = v_tenant AND _name LIKE 'agreements/' || be.id::text || '%'
     ) THEN RETURN true; END IF;
  RETURN false;
END; $function$
;

CREATE OR REPLACE FUNCTION public.funding_period_status(_care_plan_id uuid, _on date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  p public.funding_periods;
  v_spent numeric := 0; v_commit numeric := 0;
  v_available numeric; v_committed numeric; v_remaining numeric;
  v_days int; v_elapsed int; v_pct_time numeric; v_pct_spent numeric;
  v_flag text;
begin
  if v_tenant is null then return jsonb_build_object('error', 'no_tenant'); end if;

  select * into p from public.funding_periods
   where care_plan_id = _care_plan_id and tenant_id = v_tenant
     and _on between period_start and period_end;

  if p.id is null then
    -- Distinguish "this plan has no periods at all" from "no period covers this date": the first is a
    -- setup gap, the second usually means a plan has lapsed. Reporting both as "unknown" hides which.
    if exists (select 1 from public.funding_periods
                where care_plan_id = _care_plan_id and tenant_id = v_tenant) then
      return jsonb_build_object('has_period', false, 'reason', 'no_period_covers_date', 'on', _on);
    end if;
    return jsonb_build_object('has_period', false, 'reason', 'no_periods_defined', 'on', _on);
  end if;

  -- Ledger entries for this plan's buckets, attributed by SERVICE date where a shift is linked.
  select
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'debit'), 0),
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'commit'), 0)
  into v_spent, v_commit
  from public.budget_ledger bl
  join public.funding_buckets fb on fb.id = bl.funding_bucket_id
  left join public.client_shifts cs on cs.id = bl.shift_id
  where fb.care_plan_id = _care_plan_id
    and bl.tenant_id = v_tenant
    and coalesce(cs.shift_date, bl.created_at::date) between p.period_start and p.period_end;

  v_available := p.released_amount + p.carryover_in;
  -- Mirrors recompute_funding_bucket_balance: a debit releases its earlier commit.
  v_committed := greatest(0, v_commit - v_spent);
  v_remaining := v_available - v_spent - v_committed;

  v_days    := (p.period_end - p.period_start) + 1;
  v_elapsed := least(greatest((_on - p.period_start) + 1, 0), v_days);
  v_pct_time  := case when v_days > 0 then round((v_elapsed::numeric / v_days) * 100, 1) end;
  v_pct_spent := case when v_available > 0
                      then round(((v_spent + v_committed) / v_available) * 100, 1) end;

  -- Burn rate is the actual signal: "spent 60% with 30% of the period gone" is the warning, not the
  -- raw balance, which looks healthy right up until it isn't.
  v_flag := case
    when v_available <= 0 then 'no_funds_released'
    when v_remaining < 0 then 'overspent'
    when v_pct_spent is not null and v_pct_time is not null and v_pct_spent >= 100 then 'exhausted'
    when v_pct_spent is not null and v_pct_time is not null and v_pct_spent > v_pct_time + 15 then 'burning_fast'
    else 'on_track' end;

  return jsonb_build_object(
    'has_period', true,
    'period_id', p.id, 'sequence', p.sequence,
    'period_start', p.period_start, 'period_end', p.period_end,
    'released', p.released_amount, 'carryover_in', p.carryover_in,
    'available', v_available,
    'spent', v_spent, 'committed', v_committed, 'remaining', v_remaining,
    'pct_time_elapsed', v_pct_time, 'pct_funds_used', v_pct_spent,
    'flag', v_flag, 'on', _on
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.funding_periods_at_risk(_on date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_out jsonb;
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(x order by (x->>'pct_funds_used')::numeric desc), '[]'::jsonb) into v_out
  from (
    select public.funding_period_status(cp.id, _on)
           || jsonb_build_object('care_plan_id', cp.id, 'client_id', cp.client_id) as x
    from public.care_plans cp
    where cp.tenant_id = v_tenant
      and exists (select 1 from public.funding_periods fp
                   where fp.care_plan_id = cp.id and _on between fp.period_start and fp.period_end)
  ) t
  where (x->>'flag') in ('overspent', 'exhausted', 'burning_fast', 'no_funds_released');
  return v_out;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.get_ai_connection_secret(_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_role text := current_setting('role', true); r public.tenant_ai_connections;
begin
  -- Edge functions only. `authenticated` and `anon` must never reach this, and a definer function
  -- cannot rely on RLS to stop them, so the check is explicit.
  if coalesce(v_role, '') not in ('service_role', 'postgres', 'supabase_admin', 'none') then
    raise exception 'forbidden: service_role only' using errcode = '42501';
  end if;

  select * into r from public.tenant_ai_connections where tenant_id = _tenant_id and is_active;
  if r.tenant_id is null then return jsonb_build_object('connected', false); end if;

  update public.tenant_ai_connections set last_used_at = now() where tenant_id = _tenant_id;

  return jsonb_build_object(
    'connected', true,
    'provider', r.provider,
    'endpoint_url', r.endpoint_url,
    'model', r.model,
    'api_key', case when r.api_key_enc is not null
                    then pgp_sym_decrypt(r.api_key_enc, public._pii_key()) end
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.get_conflict_disclosure_register(_participant_id uuid DEFAULT NULL::uuid, _limit integer DEFAULT 200)
 RETURNS TABLE(disclosure_id uuid, participant_id uuid, participant_name text, disclosure_type text, provider_id uuid, provider_name text, provider_affiliated boolean, context_ref uuid, disclosure_text text, shown_at timestamp with time zone, acknowledged_at timestamp with time zone, acknowledged_via text, created_by_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ndis'
AS $function$
  SELECT d.id, d.participant_id, c.name, d.disclosure_type, d.provider_id, p.entity_name,
         CASE WHEN d.provider_id IS NULL THEN NULL
              ELSE public.is_provider_affiliated(d.provider_id) END,
         d.context_ref, d.disclosure_text, d.shown_at, d.acknowledged_at, d.acknowledged_via,
         pr.full_name
  FROM public.conflict_disclosures d
  LEFT JOIN public.clients c   ON c.id = d.participant_id
  LEFT JOIN ndis.providers p   ON p.id = d.provider_id
  LEFT JOIN public.profiles pr ON pr.id = d.created_by
  WHERE (_participant_id IS NULL OR d.participant_id = _participant_id)
    AND (
      public.has_role(auth.uid(), 'platform_admin'::app_role)
      OR (
        d.tenant_id = public.get_user_tenant_id(auth.uid())
        AND (
          public.has_role(auth.uid(), 'company_admin'::app_role)
          OR public.has_role(auth.uid(), 'manager'::app_role)
          -- An auditor is here to read exactly this; writes stay blocked by auditor_no_*.
          OR public.current_user_is_auditor()
        )
      )
    )
  ORDER BY COALESCE(d.acknowledged_at, d.shown_at) DESC NULLS LAST
  LIMIT GREATEST(1, LEAST(COALESCE(_limit, 200), 1000));
$function$
;

CREATE OR REPLACE FUNCTION public.get_entity_caseload_utilisation()
 RETURNS TABLE(participant_id uuid, participant_name text, service_kind text, entity_id uuid, entity_name text, engaged_since timestamp with time zone, care_plan_id uuid, plan_start_date date, plan_end_date date, plan_status text, management_type text, plan_total_budget numeric, buckets jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH caseload AS (
    SELECT DISTINCT ON (c.id, b.id)
           c.id  AS participant_id,
           c.name AS participant_name,
           pe.service_kind,
           b.id  AS entity_id,
           COALESCE(b.trading_name, b.legal_name) AS entity_name,
           pe.chosen_at AS engaged_since
    FROM public.business_entity_members m
    JOIN public.business_entities b ON b.id = m.entity_id
    JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'
    JOIN public.clients c ON c.id = pe.participant_id AND c.deleted_at IS NULL
    WHERE m.user_id = auth.uid() AND m.active
  ),
  -- The participant's current plan: prefer an active one, then the latest start date.
  plan AS (
    SELECT DISTINCT ON (cp.client_id)
           cp.client_id, cp.id, cp.plan_start_date, cp.plan_end_date,
           cp.status::text AS status, cp.management_type::text AS management_type, cp.total_budget
    FROM public.care_plans cp
    JOIN caseload cl ON cl.participant_id = cp.client_id
    ORDER BY cp.client_id,
             (cp.status = 'active') DESC,
             cp.plan_start_date DESC NULLS LAST
  )
  SELECT cl.participant_id,
         cl.participant_name,
         cl.service_kind,
         cl.entity_id,
         cl.entity_name,
         cl.engaged_since,
         p.id,
         p.plan_start_date,
         p.plan_end_date,
         p.status,
         p.management_type,
         p.total_budget,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'id', fb.id,
                    'category_name', fb.category_name,
                    'category_code', fb.category_code,
                    'support_category', fb.support_category,
                    'allocated_amount', fb.allocated_amount,
                    'spent_amount', COALESCE(fb.spent_amount, 0),
                    'committed_amount', COALESCE(fb.committed_amount, 0)
                  ) ORDER BY fb.category_name)
           FROM public.funding_buckets fb
           WHERE fb.client_id = cl.participant_id
             AND COALESCE(fb.is_active, true)
             -- Buckets for the resolved plan when they carry one; plan-less buckets always count.
             AND (p.id IS NULL OR fb.care_plan_id IS NULL OR fb.care_plan_id = p.id)
         ), '[]'::jsonb) AS buckets
  FROM caseload cl
  LEFT JOIN plan p ON p.client_id = cl.participant_id
  ORDER BY cl.participant_name;
$function$
;

CREATE OR REPLACE FUNCTION public.get_my_coordination_billing()
 RETURNS TABLE(entry_id uuid, entity_id uuid, participant_id uuid, participant_name text, coordinator_name text, support_item_number text, description text, duration_minutes numeric, unit_price numeric, total_amount numeric, status text, created_at timestamp with time zone, invoice_id uuid, invoice_number text, invoice_status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT e.id,
         b.id            AS entity_id,
         e.client_id,
         c.name          AS participant_name,
         COALESCE(p.full_name, 'Coordinator') AS coordinator_name,
         e.support_item_number,
         e.description,
         e.duration_minutes,
         e.unit_price,
         e.total_amount,
         e.status,
         e.created_at,
         e.invoice_id,
         i.invoice_number,
         i.status        AS invoice_status
  FROM public.coordinator_billing_entries e
  JOIN public.business_entities b
    ON EXISTS (
      -- the participant is actively engaged with this entity
      SELECT 1 FROM public.participant_engagements pe
      WHERE pe.entity_id = b.id AND pe.participant_id = e.client_id AND pe.status = 'active'
    )
   AND EXISTS (
      -- the coordinator who logged the time belongs to this entity
      SELECT 1 FROM public.business_entity_members bm
      WHERE bm.entity_id = b.id AND bm.user_id = e.user_id AND bm.active
    )
  -- and the CALLER belongs to that same entity
  JOIN public.business_entity_members me
    ON me.entity_id = b.id AND me.user_id = auth.uid() AND me.active
  LEFT JOIN public.clients c  ON c.id = e.client_id
  LEFT JOIN public.profiles p ON p.id = e.user_id
  LEFT JOIN public.invoices i ON i.id = e.invoice_id
  ORDER BY e.created_at DESC;
$function$
;

CREATE OR REPLACE FUNCTION public.get_my_entity_profile()
 RETURNS TABLE(entity_id uuid, entity_type text, legal_name text, trading_name text, abn text, contact_email text, registered_address text, ndis_registration_id text, status text, onboarding_status text, member_role text, can_edit boolean, umbrella_tenant_name text, has_own_workspace boolean, active_participants integer, team_members integer, bank_details_on_file boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT b.id,
         b.entity_type,
         b.legal_name,
         b.trading_name,
         b.abn,
         b.contact_email,
         b.registered_address,
         b.ndis_registration_id,
         b.status::text,
         b.onboarding_status::text,
         m.role::text,
         (m.role IN ('owner','admin')) AS can_edit,
         t.name AS umbrella_tenant_name,
         (b.own_tenant_id IS NOT NULL) AS has_own_workspace,
         (SELECT count(*)::int FROM public.participant_engagements pe
           WHERE pe.entity_id = b.id AND pe.status = 'active') AS active_participants,
         (SELECT count(*)::int FROM public.business_entity_members mm
           WHERE mm.entity_id = b.id AND mm.active) AS team_members,
         -- Presence only. The value itself never leaves the server here.
         (b.bank_account_number_enc IS NOT NULL OR NULLIF(btrim(COALESCE(b.bank_account_number,'')),'') IS NOT NULL) AS bank_details_on_file
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  LEFT JOIN public.tenants t ON t.id = b.tenant_id
  WHERE m.user_id = auth.uid() AND m.active
  ORDER BY b.legal_name;
$function$
;

CREATE OR REPLACE FUNCTION public.get_my_job_offers()
 RETURNS TABLE(offer_id uuid, listing_id uuid, offer_status text, listing_status text, service_summary text, service_type text, frequency text, hours_per_visit numeric, starts_on date, suburb text, funding_note text, details text, approved_by_name text, approved_at timestamp with time zone, respond_by date, others_notified integer, participant_name text, offered_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  select o.id, l.id,
         case when o.status = 'offered' and l.respond_by < (now() at time zone 'Australia/Sydney')::date
              then 'expired' else o.status end,
         l.status, l.service_summary, l.service_type, l.frequency, l.hours_per_visit, l.starts_on,
         l.suburb,
         -- Free text can identify the participant: only once this subcontractor has taken the work.
         case when o.status = 'accepted' then l.funding_note end,
         case when o.status = 'accepted' then l.details end,
         dp.full_name, l.decided_at, l.respond_by,
         (select count(*)::int - 1 from public.job_board_offers o2 where o2.listing_id = l.id),
         case when o.status = 'accepted' then c.name end,
         o.offered_at
    from public.job_board_offers o
    join public.job_board_listings l on l.id = o.listing_id
    join public.clients c on c.id = l.participant_id
    left join public.profiles dp on dp.id = l.decided_by
   where exists (select 1 from public.business_entity_members m
                  where m.entity_id = o.entity_id and m.user_id = v_uid and m.active and m.role in ('owner','admin'))
   order by (o.status = 'offered') desc, o.offered_at desc
   limit 100;
end; $function$
;

CREATE OR REPLACE FUNCTION public.get_my_participant_submissions()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_client_id uuid; v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  -- The caller's OWN participant record. Not a parameter — nothing to tamper with.
  SELECT id INTO v_client_id
  FROM public.clients
  WHERE user_id = auth.uid() AND deleted_at IS NULL
  LIMIT 1;

  IF v_client_id IS NULL THEN RETURN '[]'::jsonb; END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb) INTO v_result FROM (
    SELECT r.created_at,
      jsonb_build_object('kind','reimbursement','id',r.id,'status',r.status,
        'amount_cents',r.claimable_amount_cents,'created_at',r.created_at,
        'doc_name',NULL,
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u
                       WHERE u.bucket='intake-uploads' AND u.path=r.evidence_ref)) AS x
    FROM public.reimbursements r WHERE r.participant_id = v_client_id
    UNION ALL
    SELECT fs.created_at,
      jsonb_build_object('kind','plan_review','id',fs.id,'status',fs.status,
        'amount_cents',NULL,'created_at',fs.created_at,
        'doc_name',fs.payload->>'claim_file_name',
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u
                       WHERE u.bucket='intake-uploads' AND u.path=fs.payload->>'claim_file')) AS x
    FROM public.form_submissions fs
    WHERE fs.form_type='plan_review' AND fs.participant_id = v_client_id
  ) sub;

  RETURN v_result;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_participant_plan_statement(_participant_id uuid, _from date DEFAULT NULL::date, _to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from date := coalesce(_from, date_trunc('year', current_date)::date);
  v_to   date := coalesce(_to, current_date);
  v_client record;
  v_result jsonb;
begin
  select c.id, c.name, c.ndis_number_mask, c.plan_management_type, c.tenant_id
    into v_client
  from public.clients c
  where c.id = _participant_id and c.deleted_at is null;
  if not found then raise exception 'Participant not found'; end if;

  if not (
    exists (
      select 1 from public.business_entity_members m
      join public.participant_engagements pe
        on pe.entity_id = m.entity_id and pe.status = 'active'
      where m.user_id = auth.uid() and m.active
        and pe.participant_id = _participant_id
    )
    or (
      public.get_user_tenant_id(auth.uid()) = v_client.tenant_id
      and (public.has_role(auth.uid(),'manager'::app_role)
           or public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)
           or public.has_role(auth.uid(),'auditor'::app_role))
    )
    or exists (select 1 from public.clients c2 where c2.id = _participant_id and c2.user_id = auth.uid())
  ) then
    raise exception 'Not authorised to view this participant''s statement' using errcode = '42501';
  end if;

  with
  txns as (
    select i.id,
           i.invoice_number,
           i.issued_date,
           i.total,
           i.status::text as status,
           coalesce(pi.provider_name, prov.entity_name, i.reference, 'Provider') as provider_name,
           (select max(p.paid_at) from public.payments p where p.invoice_id = i.id) as paid_at,
           bi.funding_bucket_id,
           fb.category_name as budget_category
    from public.invoices i
    left join public.pm_invoice_intake pi on pi.invoice_id = i.id
    left join public.pm_invoice_reviews r on r.invoice_id = i.id
    left join ndis.providers prov on prov.id = r.provider_id
    left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled
    left join public.funding_buckets fb on fb.id = bi.funding_bucket_id
    where i.deleted_at is null
      and (i.tenant_id = v_client.tenant_id or i.source_type = 'pm_intake')
and i.issued_date between v_from and v_to
      -- Index-usable prefilter over the two ways an invoice reaches a participant, then the
      -- authoritative resolver so the statement uses the same precedence as the review queue.
      and (
        (i.source_type = 'participant_week' and i.status::text <> 'draft' and i.billing_client_id = _participant_id)
        or (i.source_type = 'client_shift' and exists (
select 1 from public.client_shifts cs
            where cs.id = i.source_id and cs.client_id = _participant_id))
        or exists (select 1 from public.pm_invoice_intake pi2
                   where pi2.invoice_id = i.id and pi2.participant_id = _participant_id)
      )
      and public.resolve_invoice_participant(i.id) = _participant_id
  ),
  cats as (
    select b.id, b.category_name, b.category_code,
           b.allocated_amount,
           coalesce(b.spent_amount, 0) as spent_amount,
           coalesce(b.committed_amount, 0) as committed_amount,
           b.effective_from, b.effective_until
    from public.funding_buckets b
    where b.client_id = _participant_id and coalesce(b.is_active, true)
  )
  select jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_client.id,
      'name', v_client.name,
      'ndis_number', v_client.ndis_number_mask,
      'plan_management_type', v_client.plan_management_type::text
    ),
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'generated_at', now(),
    'totals', jsonb_build_object(
      'allocated', (select coalesce(sum(allocated_amount), 0) from cats),
      'spent', (select coalesce(sum(spent_amount), 0) from cats),
      'committed', (select coalesce(sum(committed_amount), 0) from cats),
      'remaining', (select coalesce(sum(allocated_amount - spent_amount - committed_amount), 0) from cats),
      'invoiced_in_period', (select coalesce(sum(total), 0) from txns),
      'paid_in_period', (select coalesce(sum(total), 0) from txns where paid_at is not null)
    ),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category_name', category_name,
        'category_code', category_code,
        'allocated', allocated_amount,
        'spent', spent_amount,
        'committed', committed_amount,
        'remaining', allocated_amount - spent_amount - committed_amount,
        'effective_from', effective_from,
        'effective_until', effective_until
      ) order by category_name)
      from cats), '[]'::jsonb),
    'providers', coalesce((
      select jsonb_agg(x order by x->>'provider_name')
      from (
        select jsonb_build_object(
          'provider_name', provider_name,
          'invoice_count', count(*),
          'total', sum(total),
          'paid', sum(total) filter (where paid_at is not null)
        ) as x
        from txns group by provider_name
      ) s), '[]'::jsonb),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_id', id,
        'invoice_number', invoice_number,
        'date', issued_date,
        'provider_name', provider_name,
        'budget_category', budget_category,
        'amount', total,
        'status', status,
        'paid_at', paid_at
      ) order by issued_date desc, invoice_number)
      from txns), '[]'::jsonb),
    -- Surfaced so the statement never quietly under-reports: an invoice with no category was paid
    -- but is not charged against any budget line, so category totals will not sum to the
    -- transaction total.
    'uncategorised_invoice_count', (select count(*) from txns where funding_bucket_id is null)
  ) into v_result;

  return v_result;
end; $function$
;

CREATE OR REPLACE FUNCTION public.get_participant_submissions(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_tenant uuid; v_result jsonb;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL THEN RETURN '[]'::jsonb; END IF;
  -- Provider staff of the participant's tenant (or PRTCAS platform_admin) may view.
  IF NOT ( public.has_role(auth.uid(),'platform_admin'::app_role)
        OR ( public.get_user_tenant_id(auth.uid()) = v_tenant
             AND ( public.has_role(auth.uid(),'manager'::app_role)
                OR public.has_role(auth.uid(),'company_admin'::app_role) ) ) ) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb) INTO v_result FROM (
    SELECT r.created_at,
      jsonb_build_object('kind','reimbursement','id',r.id,'status',r.status,
        'amount_cents',r.claimable_amount_cents,'created_at',r.created_at,
        'doc_path',r.evidence_ref, 'doc_name',NULL,
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=r.evidence_ref),
        'submitted_by',COALESCE(r.submitted_by_name,r.submitted_by_email)) AS x
    FROM public.reimbursements r WHERE r.participant_id = _client_id
    UNION ALL
    SELECT fs.created_at,
      jsonb_build_object('kind','plan_review','id',fs.id,'status',fs.status,
        'amount_cents',NULL,'created_at',fs.created_at,
        'doc_path',fs.payload->>'claim_file', 'doc_name',fs.payload->>'claim_file_name',
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=fs.payload->>'claim_file'),
        'submitted_by',fs.submitted_by_email) AS x
    FROM public.form_submissions fs WHERE fs.form_type='plan_review' AND fs.participant_id = _client_id
  ) sub;
  RETURN v_result;
END; $function$
;

CREATE OR REPLACE FUNCTION public.get_pm_invoice_queue()
 RETURNS TABLE(review_id uuid, invoice_id uuid, invoice_number text, invoice_total numeric, participant_name text, provider_name text, provider_affiliated boolean, decision text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT r.id, r.invoice_id, i.invoice_number, i.total,
         c.name, p.entity_name, r.provider_affiliated, r.decision, r.created_at
  FROM public.pm_invoice_reviews r
  JOIN public.invoices i ON i.id = r.invoice_id
  LEFT JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN ndis.providers p ON p.id = r.provider_id
  WHERE
    -- Entity side: an owner/admin of the entity, and only while the participant is still engaged.
    (
      EXISTS (
        SELECT 1 FROM public.business_entity_members m
        WHERE m.entity_id = r.entity_id
          AND m.user_id = auth.uid()
          AND m.active
          AND m.role IN ('owner', 'admin')
      )
      AND EXISTS (
        SELECT 1 FROM public.participant_engagements pe
        WHERE pe.entity_id = r.entity_id
          AND pe.participant_id = r.participant_id
          AND pe.status = 'active'
      )
    )
    -- Provider side: staff of the tenant that owns the review.
    OR (
      public.get_user_tenant_id(auth.uid()) = r.tenant_id
      AND (
        public.has_role(auth.uid(), 'manager'::app_role)
        OR public.has_role(auth.uid(), 'company_admin'::app_role)
        OR public.has_role(auth.uid(), 'platform_admin'::app_role)
      )
    )
  ORDER BY (r.decision = 'pending') DESC, r.created_at DESC;
$function$
;

CREATE OR REPLACE FUNCTION public.get_pm_payable_invoices(_entity_id uuid)
 RETURNS TABLE(invoice_id uuid, invoice_number text, invoice_date date, due_date date, total numeric, participant_id uuid, participant_name text, provider_id uuid, provider_name text, provider_abn text, provider_affiliated boolean, approved_at timestamp with time zone, suggested_bucket_id uuid, suggested_bucket_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select i.id, i.invoice_number, i.issued_date, i.due_date, i.total,
         r.participant_id, c.name,
         r.provider_id,
         coalesce(pi.provider_name, p.entity_name),
         coalesce(pi.provider_abn, p.abn),
         r.provider_affiliated,
         r.decided_at,
         -- Only ever a HINT for the UI to preselect: if the participant has exactly one live
         -- funding category there is nothing to choose. Two or more returns NULL and the operator
         -- must decide, because charging the wrong category silently corrupts their balance.
         -- min() over uuid does not exist before PG 18; text ordering is irrelevant here because
         -- the count(*) = 1 guard means there is only ever one value to pick.
         (select case when count(*) = 1 then min(b.id::text)::uuid end
            from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_until is null or b.effective_until >= current_date)),
         (select case when count(*) = 1 then min(b.category_name) end
            from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_until is null or b.effective_until >= current_date))
  from public.pm_invoice_reviews r
  join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
  left join public.clients c on c.id = r.participant_id
  left join ndis.providers p on p.id = r.provider_id
  left join public.pm_invoice_intake pi on pi.invoice_id = i.id
  where r.entity_id = _entity_id
    and r.decision = 'approved'
    and i.status <> 'paid'::invoice_status
    and not exists (
      select 1 from public.pm_payment_batch_items bi
      where bi.invoice_id = i.id and not bi.cancelled
    )
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by i.due_date nulls last, i.issued_date;
$function$
;

CREATE OR REPLACE FUNCTION public.global_search(_q text, _limit integer DEFAULT 20)
 RETURNS TABLE(kind text, id uuid, title text, subtitle text, route text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with q as (
    select
      length(btrim(coalesce(_q, ''))) as len,
      -- LIKE metacharacters escaped, then trimmed + capped so the executed query is what the UI sent
      '%' || replace(replace(replace(left(btrim(coalesce(_q, '')), 100), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' as pat,
             replace(replace(replace(left(btrim(coalesce(_q, '')), 100), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' as prefix
  ),
  hits as (
    select 'client'::text as kind, c.id, c.name as title,
           nullif(concat_ws(' - ', nullif(c.segment, ''), nullif(c.status, '')), '') as subtitle,
           '/client-management'::text as route,
           (c.name ilike q.prefix escape E'\\') as is_prefix, 1 as kind_order
      from public.clients c, q
     where q.len >= 2 and c.deleted_at is null
       and c.name ilike q.pat escape E'\\'
    union all
    select 'employee', e.id, e.full_name,
           nullif(concat_ws(' - ', nullif(e.position, ''), nullif(e.email, '')), ''),
           '/hr/employees/' || e.id::text,
           (e.full_name ilike q.prefix escape E'\\'), 2
      from public.employees e, q
     where q.len >= 2 and e.deleted_at is null
       and (e.full_name ilike q.pat escape E'\\'
            or e.email ilike q.pat escape E'\\'
            or e.position ilike q.pat escape E'\\')
    union all
    select 'care_plan', p.id, c.name,
           nullif(concat_ws(' - ', nullif(p.plan_type, ''), nullif(p.status, ''),
                  to_char(p.plan_start_date, 'DD Mon YYYY') || ' to ' || to_char(p.plan_end_date, 'DD Mon YYYY')), ''),
           '/client-management',
           (c.name ilike q.prefix escape E'\\'), 3
      from public.care_plans p
      join public.clients c on c.id = p.client_id and c.deleted_at is null, q
     where q.len >= 2
       and (c.name ilike q.pat escape E'\\' or p.id::text ilike q.pat escape E'\\')
    union all
    select 'invoice', i.id, i.invoice_number,
           nullif(concat_ws(' - ', i.status::text, nullif(i.reference, '')), ''),
           '/finance',
           (i.invoice_number ilike q.prefix escape E'\\'), 4
      from public.invoices i, q
     where q.len >= 2 and i.deleted_at is null
       and (i.invoice_number ilike q.pat escape E'\\' or i.reference ilike q.pat escape E'\\')
  )
  select h.kind, h.id, h.title, h.subtitle, h.route
    from hits h
   order by h.is_prefix desc, h.kind_order, h.title
   limit greatest(1, least(coalesce(_limit, 20), 50));
$function$
;

CREATE OR REPLACE FUNCTION public.grant_client_consent(_client_id uuid, _consent_type text, _scope text[] DEFAULT '{}'::text[], _share_with_kind text DEFAULT NULL::text, _share_with_entity_id uuid DEFAULT NULL::uuid, _share_with_name text DEFAULT NULL::text, _purpose text DEFAULT NULL::text, _expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, _source text DEFAULT 'portal'::text, _evidence_ref text DEFAULT NULL::text, _consent_text_version text DEFAULT NULL::text, _supersedes uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then
    raise exception 'client not found' using errcode = '42704';
  end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden: client belongs to another organisation' using errcode = '42501';
  end if;

  insert into public.client_consents (
    tenant_id, client_id, consent_type, scope, share_with_kind, share_with_entity_id,
    share_with_name, purpose, granted_by, granted_at, expires_at, source, evidence_ref,
    consent_text_version, supersedes
  ) values (
    v_tenant, _client_id, _consent_type, coalesce(_scope, '{}'), _share_with_kind,
    _share_with_entity_id, _share_with_name, _purpose, auth.uid(), now(), _expires_at,
    coalesce(_source, 'portal'), _evidence_ref, _consent_text_version, _supersedes
  )
  returning id into v_id;

  return v_id;
end $function$
;

CREATE OR REPLACE FUNCTION public.group_rollup(_group_id uuid, _from date DEFAULT NULL::date, _to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_owner uuid; v_is_owner boolean; v_member text;
  v_rows jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;

  v_is_owner := (v_owner = v_tenant);
  select status into v_member from public.tenant_group_members
   where group_id=_group_id and tenant_id=v_tenant;

  -- Outsiders get nothing, not even the group's existence beyond the generic error above.
  if not v_is_owner and coalesce(v_member,'') <> 'active' then
    raise exception 'forbidden: not a member of this group' using errcode='42501';
  end if;

  -- Only ACTIVE members contribute. Invited, declined and removed tenants are absent entirely.
  -- A non-owner member sees only its own line, so members cannot read each other.
  select coalesce(jsonb_agg(x order by x->>'tenant_name'), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'tenant_id', t.id,
      'tenant_name', t.name,
      'is_self', (t.id = v_tenant),
      'clients', (select count(*) from public.clients c
                   where c.tenant_id=t.id and c.deleted_at is null),
      'staff',   (select count(*) from public.employees e
                   where e.tenant_id=t.id and e.deleted_at is null and e.is_active),
      'shifts',  (select count(*) from public.client_shifts s
                   where s.tenant_id=t.id
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to)),
      'hours',   (select coalesce(round(sum(
                            case when s.end_time < s.start_time
                                 then extract(epoch from (s.end_time - s.start_time)) / 3600.0 + 24
                                 else extract(epoch from (s.end_time - s.start_time)) / 3600.0 end
                          )::numeric, 1), 0)
                    from public.client_shifts s
                   where s.tenant_id=t.id and s.start_time is not null and s.end_time is not null
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to)),
      -- invoices.total (not total_amount), attributed by issued_date and falling back to when the
      -- invoice row was created, since issued_date is nullable on drafts.
      'invoiced',(select coalesce(round(sum(i.total)::numeric, 2), 0) from public.invoices i
                   where i.tenant_id=t.id
                     and (_from is null or coalesce(i.issued_date, i.created_at::date) >= _from)
                     and (_to   is null or coalesce(i.issued_date, i.created_at::date) <= _to))
    ) as x
    from public.tenant_group_members m
    join public.tenants t on t.id = m.tenant_id
    where m.group_id=_group_id and m.status='active'
      and (v_is_owner or t.id = v_tenant)
  ) s;

  return jsonb_build_object(
    'group_id', _group_id,
    'viewer_is_owner', v_is_owner,
    'members', v_rows,
    'shared_metrics', public.group_shared_metrics(),
    'from', _from, 'to', _to
  );
end; $function$
;

CREATE OR REPLACE FUNCTION public.group_shared_metrics()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select jsonb_build_array(
    'Active clients (count)', 'Active staff (count)', 'Shifts in period (count)',
    'Rostered hours in period', 'Invoiced total in period'
  );
$function$
;

CREATE OR REPLACE FUNCTION public.has_active_consent(_client_id uuid, _consent_type text, _scope_item text DEFAULT NULL::text, _share_with_kind text DEFAULT NULL::text, _share_with_entity_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  -- TENANT GUARD. Evaluated first so a caller with no business asking gets `false` without the
  -- consent table ever being read. Fails closed: no tenant, no profile, no client → false.
  select (
      -- coalesce, not a bare comparison: auth.role() is NULL on a connection with no JWT, and
      -- `NULL or false` is NULL, which would make the whole function return NULL instead of false.
      -- A NULL consent answer is worse than a wrong one — `if not v_consent` in the change-request
      -- gate does not fire on NULL, so the caller would sail past the check. Three-valued logic is
      -- how a guard fails open; this keeps the guard strictly boolean.
      coalesce(auth.role(), '') = 'service_role'
      or exists (
        select 1 from public.clients cl
         where cl.id = _client_id
           and cl.tenant_id = public.get_user_tenant_id(auth.uid())
      )
    )
    and exists (
      select 1 from public.client_consents c
       where c.client_id = _client_id
         and c.consent_type = _consent_type
         and c.revoked_at is null
         and (c.expires_at is null or c.expires_at > now())
         and (_scope_item is null or _scope_item = any(c.scope))
         and (_share_with_kind is null or c.share_with_kind = _share_with_kind)
         and (_share_with_entity_id is null or c.share_with_entity_id = _share_with_entity_id)
    );
$function$
;

CREATE OR REPLACE FUNCTION public.has_participant_consent(_client_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  -- The same tenant guard as has_active_consent, for the same reasons: see that function for why
  -- the gate is on clients.tenant_id rather than the denormalised client_consents.tenant_id, and
  -- why the service_role test is wrapped in coalesce rather than left to three-valued logic.
  select (
      coalesce(auth.role(), '') = 'service_role'
      or exists (
        select 1 from public.clients cl
         where cl.id = _client_id
           and cl.tenant_id = public.get_user_tenant_id(auth.uid())
      )
    )
    and exists (
      select 1 from public.client_consents
       where client_id = _client_id
         and granted_at is not null
         and revoked_at is null
         and (expires_at is null or expires_at > now())
         -- A third party's attestation is evidence, not the participant's own act.
         and coalesce(source, 'portal') <> 'referral_attestation'
    );
$function$
;

CREATE OR REPLACE FUNCTION public.holiday_coverage_gaps(_year integer DEFAULT NULL::integer)
 RETURNS TABLE(jurisdiction text, yr integer, holidays bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  with wanted as (
    select j.jur, y.yr
      from unnest(array['NATIONAL','NSW','VIC','QLD','SA','WA','TAS','NT','ACT']) j(jur)
      cross join (select coalesce(_year, extract(year from current_date)::int) as yr
                  union select coalesce(_year, extract(year from current_date)::int) + 1) y
  )
  select w.jur, w.yr, count(distinct ph.holiday_date)
    from wanted w
    left join public.public_holidays ph
      on (ph.jurisdiction = w.jur or ph.jurisdiction = 'NATIONAL')
     and extract(year from ph.holiday_date)::int = w.yr
   group by w.jur, w.yr
  having (w.jur <> 'NATIONAL' and count(distinct ph.holiday_date) < 8)  -- states observe 10+ days
      or (w.jur = 'NATIONAL' and count(distinct ph.holiday_date) < 4)   -- national set alone carries ~6
   order by w.yr, w.jur;
$function$
;

CREATE OR REPLACE FUNCTION public.incident_notification_due(_reported_at timestamp with time zone, _tenant uuid, _program text, _priority smallint)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare r public.regulator_rules;
begin
  select * into r from public.regulator_rules
   where program = _program and priority = _priority and is_active
   limit 1;
  if r.id is null then
    return null;   -- no rule configured -> caller must treat as needing triage, never assume a date
  end if;
  return case r.notify_within_unit
    when 'hours'         then _reported_at + (r.notify_within_value * interval '1 hour')
    when 'calendar_days' then _reported_at + (r.notify_within_value * interval '1 day')
    when 'business_days' then public.add_business_days(_reported_at, r.notify_within_value,
                                                      public.tenant_jurisdiction(_tenant))
  end;
end; $function$
;

CREATE OR REPLACE FUNCTION public.invite_tenant_to_group(_group_id uuid, _tenant_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_target uuid; v_owner uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;
  if v_owner <> v_tenant or not public.has_role(v_uid,'company_admin'::public.app_role) then
    raise exception 'forbidden: only the group owner may invite' using errcode='42501'; end if;

  select id into v_target from public.tenants where slug = btrim(_tenant_slug);
  if v_target is null then
    -- Deliberately vague: confirming which slugs exist would let a group owner enumerate tenants.
    raise exception 'no organisation matches that identifier' using errcode='P0002'; end if;

  insert into public.tenant_group_members (group_id, tenant_id, status, invited_by)
  values (_group_id, v_target, 'invited', v_uid)
  on conflict (group_id, tenant_id) do update
    set status = case when public.tenant_group_members.status = 'active' then 'active' else 'invited' end,
        invited_by = excluded.invited_by, invited_at = now(),
        responded_at = null, responded_by = null;

  return jsonb_build_object('invited', true);
end; $function$
;

CREATE OR REPLACE FUNCTION public.is_valid_abn(_abn text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
declare
  d      text;
  w      int[] := array[10,1,3,5,7,9,11,13,15,17,19];
  total  int   := 0;
  i      int;
begin
  if _abn is null then return false; end if;
  d := regexp_replace(_abn, '[^0-9]', '', 'g');
  if length(d) <> 11 then return false; end if;
  if left(d, 1) = '0' then return false; end if;
  -- Step 1 applies to the first digit only; it can never go negative here because of the check above.
  total := (substr(d, 1, 1)::int - 1) * w[1];
  for i in 2..11 loop
    total := total + substr(d, i, 1)::int * w[i];
  end loop;
  return total % 89 = 0;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.leave_tenant_group(_group_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  -- Withdrawal is unilateral and immediate: consent that cannot be revoked is not consent.
  update public.tenant_group_members
     set status='removed', responded_by=v_uid, responded_at=now()
   where group_id=_group_id and tenant_id=v_tenant;
end; $function$
;

CREATE OR REPLACE FUNCTION public.link_my_employee_record()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_tenant uuid;
  v_id     uuid;
begin
  if v_uid is null then return null; end if;
  select lower(u.email) into v_email from auth.users u where u.id = v_uid;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or v_email is null then return null; end if;

  -- Already linked in this tenant → done.
  select e.id into v_id
    from public.employees e
   where e.tenant_id = v_tenant and e.user_id = v_uid and e.deleted_at is null
   limit 1;
  if v_id is not null then return v_id; end if;

  -- Link the (single) unlinked row whose email matches the login.
  update public.employees e
     set user_id = v_uid, updated_at = now()
   where e.id = (
     select e2.id from public.employees e2
      where e2.tenant_id = v_tenant and e2.user_id is null and e2.deleted_at is null
        and lower(e2.email) = v_email
      order by e2.created_at
      limit 1)
  returning e.id into v_id;
  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.location_rollup(_from date DEFAULT NULL::date, _to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]'::jsonb) into v_out
  from (
    select jsonb_build_object(
      'location_id', l.id,
      'name', l.name,
      'code', l.code,
      'state', l.state,
      'is_active', l.is_active,
      'clients',  (select count(*) from public.clients c
                    where c.tenant_id = v_tenant and c.location_id = l.id and c.deleted_at is null),
      'staff',    (select count(*) from public.employees e
                    where e.tenant_id = v_tenant and e.location_id = l.id and e.deleted_at is null and e.is_active),
      'shifts',   (select count(*) from public.client_shifts s
                    where s.tenant_id = v_tenant and s.location_id = l.id
                      and (_from is null or s.shift_date >= _from)
                      and (_to   is null or s.shift_date <= _to))
    ) as x
    from public.locations l
    where l.tenant_id = v_tenant
  ) t;

  -- Unattributed rows are reported as their own bucket rather than silently dropped: a rollup that
  -- hides 200 unassigned shifts reads as "we have no gaps" when the opposite is true.
  return jsonb_build_object(
    'locations', v_out,
    'unattributed', jsonb_build_object(
      'clients', (select count(*) from public.clients c
                   where c.tenant_id = v_tenant and c.location_id is null and c.deleted_at is null),
      'staff',   (select count(*) from public.employees e
                   where e.tenant_id = v_tenant and e.location_id is null and e.deleted_at is null and e.is_active),
      'shifts',  (select count(*) from public.client_shifts s
                   where s.tenant_id = v_tenant and s.location_id is null
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to))
    )
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.lodge_privacy_complaint(_tenant_id uuid, _what_happened text, _complainant_name text DEFAULT NULL::text, _complainant_email text DEFAULT NULL::text, _complainant_phone text DEFAULT NULL::text, _is_anonymous boolean DEFAULT false, _acting_for_individual boolean DEFAULT false, _information_involved text DEFAULT NULL::text, _occurred_on date DEFAULT NULL::date, _desired_outcome text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_id uuid; v_ref text;
begin
  if coalesce(btrim(_what_happened), '') = '' then
    raise exception 'describe what happened' using errcode='22023';
  end if;
  if not _is_anonymous
     and coalesce(btrim(_complainant_email),'') = ''
     and coalesce(btrim(_complainant_phone),'') = '' then
    raise exception 'give an email or phone number so we can respond, or lodge it anonymously'
      using errcode='22023';
  end if;
  if not exists (select 1 from public.tenants where id = _tenant_id) then
    raise exception 'unknown organisation' using errcode='42704';
  end if;

  insert into public.privacy_complaints (
    tenant_id, what_happened, complainant_name, complainant_email, complainant_phone,
    is_anonymous, acting_for_individual, information_involved, occurred_on, desired_outcome)
  values (
    _tenant_id, btrim(_what_happened), nullif(btrim(_complainant_name),''),
    nullif(btrim(_complainant_email),''), nullif(btrim(_complainant_phone),''),
    coalesce(_is_anonymous,false), coalesce(_acting_for_individual,false),
    nullif(btrim(_information_involved),''), _occurred_on, nullif(btrim(_desired_outcome),''))
  returning id, reference into v_id, v_ref;

  return v_ref;
end $function$
;

CREATE OR REPLACE FUNCTION public.log_participant_note(_participant_id uuid, _content text, _note_type text DEFAULT 'progress'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_entity uuid; v_entity_type text; v_tenant uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF COALESCE(length(btrim(_content)), 0) < 1 THEN RAISE EXCEPTION 'note content required'; END IF;
  v_entity := public._caller_delivery_entity(_participant_id);
  IF v_entity IS NULL THEN RAISE EXCEPTION 'not_authorised'; END IF;

  -- Care record = care deliverers only. A plan-management entity administers funding.
  SELECT entity_type INTO v_entity_type FROM public.business_entities WHERE id = v_entity;
  IF v_entity_type = 'plan_management' THEN
    RAISE EXCEPTION 'plan managers cannot author clinical notes — plan management administers funding, not care delivery'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  INSERT INTO public.client_notes (tenant_id, client_id, author_id, note_type, content, delivered_by_entity_id)
  VALUES (v_tenant, _participant_id, v_uid::text, COALESCE(NULLIF(btrim(_note_type), ''), 'progress'), btrim(_content), v_entity)
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'subcontractor_care_note', 'client_notes',
          jsonb_build_object('participant_id', _participant_id, 'entity_id', v_entity, 'note_id', v_id));
  RETURN v_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.map_atsi_status(_raw text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case lower(btrim(coalesce(_raw, '')))
    when 'aboriginal'                then 'aboriginal'
    when 'torres strait islander'    then 'torres_strait_islander'
    when 'both'                      then 'both'
    when 'no'                        then 'neither'
    when 'neither'                   then 'neither'
    when 'prefer not to say'         then 'not_stated'
    -- Already-canonical values pass through, so a portal form can send either shape.
    when 'torres_strait_islander'    then 'torres_strait_islander'
    when 'not_stated'                then 'not_stated'
    else null
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.ndis_provider_portal_data(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE _pid uuid; _provider jsonb; _participants jsonb; _remittances jsonb;
BEGIN
  IF _user_id IS NULL THEN RETURN NULL; END IF;

  SELECT provider_id INTO _pid FROM (
    SELECT pu.provider_id FROM ndis.provider_users pu WHERE pu.user_id = _user_id
    UNION
    SELECT e.provider_id FROM public.employees e
      WHERE e.user_id = _user_id AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL
  ) x
  LIMIT 1;
  IF _pid IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_build_object('id', p.id, 'entity_name', p.entity_name, 'abn', p.abn,
    'supplier_type', p.supplier_type, 'status', p.status)
  INTO _provider FROM ndis.providers p WHERE p.id = _pid;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'allocation_id', a.id, 'participant_id', c.id, 'name', c.name,
      'ndis_number', c.ndis_number_mask, 'plan_management_type', c.plan_management_type,
      'status', c.status, 'suburb', c.city, 'state', c.state, 'allocated_at', a.allocated_at
    ) ORDER BY c.name), '[]'::jsonb)
  INTO _participants
  FROM ndis.provider_allocations a JOIN public.clients c ON c.id = a.participant_id
  WHERE a.provider_id = _pid AND a.status = 'active';

  -- The provider's OWN remittances only. Deliberately excludes client_id / shift_id: this is a
  -- payment statement, and the provider already sees the participants they're allocated to above.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', r.id, 'created_at', r.created_at, 'gross_amount', r.gross_amount,
      'platform_fee_pct', r.platform_fee_pct, 'platform_fee_amount', r.platform_fee_amount,
      'remittance_amount', r.remittance_amount, 'status', r.status, 'fee_tier', r.fee_tier
    ) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO _remittances
  FROM public.provider_remittances r
  WHERE r.provider_id = _pid;

  RETURN jsonb_build_object('provider', _provider, 'participants', _participants, 'remittances', _remittances);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.next_invoice_number(_tenant uuid, _prefix text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v bigint;
begin
  -- A real user may only draw their own tenant's sequence. auth.uid() is NULL for the internal
  -- callers (pg_cron sweeper; worker_mobile_clock_out runs on a PIN session, not a Supabase JWT),
  -- so this never blocks server-side billing.
  if auth.uid() is not null and _tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;

  insert into public.invoice_counters (tenant_id, prefix, last_value)
  values (_tenant, _prefix, 1)
  on conflict (tenant_id, prefix)
  do update set last_value = invoice_counters.last_value + 1
  returning last_value into v;

  if v = 1 then
    -- STRICT suffix match: only "<prefix>-<digits>" seeds the sequence. The "<prefix>-T<ms>"
    -- fallback is deliberately excluded.
    select greatest(1, coalesce(max((regexp_match(invoice_number, '-(\d+)$'))[1]::bigint), 0) + 1)
      into v
    from public.invoices
    where tenant_id = _tenant and invoice_number ~ ('^' || _prefix || '-\d+$');
    update public.invoice_counters set last_value = v
    where tenant_id = _tenant and prefix = _prefix;
  end if;

  return _prefix || '-' || lpad(v::text, 4, '0');
end; $function$
;

CREATE OR REPLACE FUNCTION public.notify_managers_of_audit(_audit_result_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ar public.audit_results%ROWTYPE;
  n integer := 0;
BEGIN
  SELECT * INTO ar FROM public.audit_results WHERE id = _audit_result_id;
  IF ar.id IS NULL THEN RAISE EXCEPTION 'audit result not found'; END IF;
  -- Only the auditor who authored the result may fire the notification.
  IF ar.auditor_user_id <> auth.uid() THEN RAISE EXCEPTION 'not authorised'; END IF;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT DISTINCT
    ar.tenant_id,
    ur.user_id,
    'Shift audit completed',
    CASE WHEN ar.result = 'pass' THEN 'An auditor marked a shift audit as PASSED.'
         ELSE 'An auditor flagged non-compliant items in a shift audit.' END
      || CASE WHEN ar.follow_up_required THEN ' Follow-up required.' ELSE '' END,
    CASE WHEN ar.result = 'pass' THEN 'info' ELSE 'warning' END,
    '/audit-reports'
  FROM public.user_roles ur
  WHERE ur.role IN ('manager','company_admin','platform_admin')
    AND public.get_user_tenant_id(ur.user_id) = ar.tenant_id;

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.nudge_undeclared_registrations(_program text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_n int := 0; rec record;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if _program is not null and _program not in ('ndis','aged_care') then
    raise exception 'invalid program: %', _program using errcode = '22023';
  end if;

  for rec in
    select distinct t.id as tenant_id, ur.user_id, p.program
      from public.tenants t
      cross join unnest(case when _program is null then array['ndis','aged_care']
                             else array[_program] end) as p(program)
      join public.profiles pr on pr.tenant_id = t.id
      join public.user_roles ur on ur.user_id = pr.id and ur.role = 'company_admin'::app_role
     where coalesce(t.is_platform, false) = false
       and not exists (select 1 from public.tenant_registrations r
                        where r.tenant_id = t.id and r.program = p.program)
       -- Only nudge about a programme they actually operate in.
       and exists (select 1 from public.tenant_capabilities tc
                    where tc.tenant_id = t.id and tc.enabled
                      and tc.capability = 'care.' || p.program)
       -- Don't re-send if an unread nudge for this programme is already sitting there.
       and not exists (select 1 from public.notifications n
                        where n.tenant_id = t.id and n.user_id = ur.user_id and not n.is_read
                          and n.title = upper(p.program) || ' registration not declared')
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (rec.tenant_id, rec.user_id,
      upper(rec.program) || ' registration not declared',
      'You have not told us whether you are a registered ' || upper(rec.program) || ' provider. '
      || 'Until you declare it we cannot route your claims — declare it in Admin → Registration.',
      'warning', false, '/admin');
    v_n := v_n + 1;
  end loop;

  return v_n;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.portal_user_tenant(_uid uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT tenant_id FROM (
    SELECT tenant_id, 1 AS p FROM public.family_portal_users
      WHERE user_id = _uid AND COALESCE(is_active, true) = true AND revoked_at IS NULL
    UNION ALL
    SELECT tenant_id, 2 AS p FROM public.clients
      WHERE user_id = _uid AND deleted_at IS NULL
  ) t ORDER BY p LIMIT 1;
$function$
;

CREATE OR REPLACE FUNCTION public.privacy_obligations_due(_tenant uuid DEFAULT NULL::uuid)
 RETURNS TABLE(kind text, id uuid, reference text, what text, due_at timestamp with time zone, days_remaining numeric, overdue boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  with t as (select coalesce(_tenant, public.get_user_tenant_id(auth.uid())) as tid)
  select 'complaint_acknowledgement', c.id, c.reference, left(c.what_happened, 120),
         c.acknowledge_due_at,
         round(extract(epoch from (c.acknowledge_due_at - now()))/86400.0, 1),
         c.acknowledge_due_at < now()
    from public.privacy_complaints c, t
   where c.tenant_id = t.tid and c.acknowledged_at is null
     and c.status not in ('closed','withdrawn')
  union all
  select 'complaint_response', c.id, c.reference, left(c.what_happened, 120),
         c.response_due_at,
         round(extract(epoch from (c.response_due_at - now()))/86400.0, 1),
         c.response_due_at < now()
    from public.privacy_complaints c, t
   where c.tenant_id = t.tid and c.responded_at is null
     and c.status not in ('closed','withdrawn')
  union all
  select 'breach_assessment', b.id, b.reference, left(b.description, 120),
         b.assessment_due_at,
         round(extract(epoch from (b.assessment_due_at - now()))/86400.0, 1),
         b.assessment_due_at < now()
    from public.data_breach_assessments b, t
   where b.tenant_id = t.tid and b.assessment_completed_at is null
     and b.status not in ('closed','not_eligible')
  union all
  -- An eligible breach that has been assessed but not notified is the most urgent state there is:
  -- the obligation is "as soon as practicable", so there is no future due date to count down to.
  select 'oaic_notification', b.id, b.reference, left(b.description, 120),
         b.assessment_completed_at,
         0, true
    from public.data_breach_assessments b, t
   where b.tenant_id = t.tid and coalesce(b.is_eligible_data_breach,false)
     and b.oaic_notified_at is null and b.status <> 'closed'
  order by 5 nulls last;
$function$
;

CREATE OR REPLACE FUNCTION public.process_subcontractor_document_expiries()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r record; v_window text; v_days int;
BEGIN
  -- Reminder ladder: 3 months / 1 month / 1 week / 1 day before expiry, once per window.
  FOR r IN
    SELECT d.id, d.entity_id, d.doc_type, d.expires_at, d.last_reminder_window, be.tenant_id, be.legal_name,
           (d.expires_at - current_date) AS days_left
    FROM public.business_entity_documents d
    JOIN public.business_entities be ON be.id = d.entity_id
    JOIN public.subcontractor_requirements rq ON rq.entity_type = be.entity_type AND rq.doc_type = d.doc_type AND rq.has_expiry
    WHERE be.onboarding_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at >= current_date
  LOOP
    v_days := r.days_left;
    v_window := CASE WHEN v_days <= 1 THEN '1d' WHEN v_days <= 7 THEN '1w' WHEN v_days <= 30 THEN '1m' WHEN v_days <= 90 THEN '3m' ELSE NULL END;
    IF v_window IS NOT NULL AND r.last_reminder_window IS DISTINCT FROM v_window THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
      SELECT r.tenant_id, m.user_id, 'Compliance document expiring',
        r.legal_name || ': ' || r.doc_type || ' expires in ' || v_days || ' day(s). Renew it to avoid suspension.',
        'compliance_expiry', '/entity'
      FROM public.business_entity_members m WHERE m.entity_id = r.entity_id AND m.active;
      UPDATE public.business_entity_documents SET last_reminder_window = v_window, last_reminder_at = now() WHERE id = r.id;
    END IF;
  END LOOP;

  -- Auto-suspend any active entity with a required, expiring doc now past expiry.
  UPDATE public.business_entities be SET onboarding_status='suspended', status='suspended', updated_at=now()
  WHERE be.onboarding_status = 'active'
    AND EXISTS (SELECT 1 FROM public.subcontractor_requirements rq
      JOIN public.business_entity_documents d ON d.entity_id = be.id AND d.doc_type = rq.doc_type
      WHERE rq.entity_type = be.entity_type AND rq.is_required AND rq.has_expiry
        AND d.expires_at IS NOT NULL AND d.expires_at < current_date);
END; $function$
;

CREATE OR REPLACE FUNCTION public.provider_respond_audit_note(_note_id uuid, _response text, _response_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_tenant uuid; v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _response_status NOT IN ('actioned','reflected','disputed') THEN RAISE EXCEPTION 'invalid response status'; END IF;
  IF COALESCE(btrim(_response),'') = '' THEN RAISE EXCEPTION 'response text required'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.audit_notes WHERE id = _note_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'note not found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = v_tenant
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
        OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  UPDATE public.audit_notes
     SET provider_response = _response, provider_response_status = _response_status,
         provider_response_by = v_uid, provider_response_at = now(),
         auditor_reviewed_at = NULL,      -- a fresh response reopens it for the auditor to review
         updated_at = now()
   WHERE id = _note_id;
END; $function$
;

CREATE OR REPLACE FUNCTION public.provision_sah_quarter_budget(_client_id uuid, _classification integer, _quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_plan uuid;
  v_qbudget numeric;
  v_cmpct numeric;
  v_care numeric;
  v_service numeric;
  v_qend date;
  v_existing int;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant <> public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT quarterly_budget, COALESCE(care_management_pct, 10) INTO v_qbudget, v_cmpct
    FROM public.sah_classification_budgets
   WHERE classification = _classification AND effective_from <= _quarter_start
   ORDER BY effective_from DESC LIMIT 1;
  IF v_qbudget IS NULL THEN
    RAISE EXCEPTION 'No Support at Home budget loaded for classification % effective % — load sah_classification_budgets from health.gov.au first', _classification, _quarter_start;
  END IF;

  v_qend := (_quarter_start + INTERVAL '3 months' - INTERVAL '1 day')::date;
  v_care := round(v_qbudget * v_cmpct / 100.0, 2);
  v_service := round(v_qbudget - v_care, 2);

  SELECT id INTO v_plan FROM public.care_plans
   WHERE client_id = _client_id AND segment = 'aged_care' AND status = 'active'
   ORDER BY created_at DESC LIMIT 1;

  SELECT count(*) INTO v_existing FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _quarter_start;
  IF v_existing > 0 THEN
    RETURN jsonb_build_object('already_provisioned', true, 'quarter_start', _quarter_start);
  END IF;

  -- Retire the prior quarter's SaH buckets so the active buckets are this quarter's.
  UPDATE public.funding_buckets SET is_active = false, updated_at = now()
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND is_active = true;

  INSERT INTO public.funding_buckets
    (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  VALUES
    (v_tenant, _client_id, v_plan, 'aged_care', 'Support at Home — Services', 'sah_service', v_service, 0, 0, _quarter_start, v_qend, true),
    (v_tenant, _client_id, v_plan, 'aged_care', 'Care Management', 'sah_care_management', v_care, 0, 0, _quarter_start, v_qend, true);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_quarter_provisioned', 'clients', _client_id,
          jsonb_build_object('classification', _classification, 'quarter_start', _quarter_start, 'quarter_end', v_qend,
                             'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service));

  RETURN jsonb_build_object('quarter_start', _quarter_start, 'quarter_end', v_qend, 'classification', _classification,
                            'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.raise_job_listing(_participant_id uuid, _service_summary text, _frequency text DEFAULT NULL::text, _hours_per_visit numeric DEFAULT NULL::numeric, _starts_on date DEFAULT NULL::date, _service_type text DEFAULT NULL::text, _funding_note text DEFAULT NULL::text, _details text DEFAULT NULL::text, _source text DEFAULT NULL::text, _source_request_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_suburb text; v_source text; v_exclude uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select tenant_id, city into v_tenant, v_suburb from public.clients
   where id = _participant_id and deleted_at is null;
  if v_tenant is null then raise exception 'participant_not_found'; end if;

  v_exclude := public._allocated_provider_entity(_participant_id, v_uid);
  if public._is_participant_coordinator(_participant_id, v_uid) then
    v_source := coalesce(_source, 'coordinator');
  elsif public.get_user_tenant_id(v_uid) = v_tenant and public.is_tenant_staff(v_uid) then
    v_source := coalesce(_source, 'staff');
  elsif v_exclude is not null then
    v_source := 'provider_cannot_deliver';
  else
    raise exception 'not_authorised';
  end if;
  if v_source not in ('client_request','family_request','provider_cannot_deliver','coordinator','staff') then
    raise exception 'invalid_source';
  end if;
  if _frequency is not null and _frequency not in ('one_off','weekly','fortnightly','monthly') then
    raise exception 'invalid_frequency';
  end if;
  -- A source request must be this participant's, in this tenant — it drives who gets notified.
  if _source_request_id is not null and not exists (
       select 1 from public.portal_requests pr
        where pr.id = _source_request_id and pr.tenant_id = v_tenant and pr.client_id = _participant_id) then
    raise exception 'invalid_source_request';
  end if;

  insert into public.job_board_listings (
    tenant_id, participant_id, source, source_request_id, service_summary, service_type, frequency,
    hours_per_visit, starts_on, suburb, funding_note, details, exclude_entity_id, raised_by)
  values (v_tenant, _participant_id, v_source, _source_request_id, btrim(_service_summary), _service_type,
    _frequency, _hours_per_visit, _starts_on, v_suburb, _funding_note, _details, v_exclude, v_uid)
  returning id into v_id;
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.record_ai_connection_check(_tenant_id uuid, _ok boolean, _error text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_role text := current_setting('role', true);
begin
  if coalesce(v_role, '') not in ('service_role', 'postgres', 'supabase_admin', 'none') then
    raise exception 'forbidden: service_role only' using errcode = '42501';
  end if;
  update public.tenant_ai_connections
     set verified_at = case when _ok then now() else null end,
         last_error  = case when _ok then null else left(coalesce(_error, 'connection check failed'), 500) end,
         updated_at  = now()
   where tenant_id = _tenant_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_ai_field_review(_flow text, _ref_id uuid, _fields jsonb, _confidence numeric DEFAULT NULL::numeric, _notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_reviewed int := 0; v_changed int := 0; f jsonb; v_action text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant'; end if;
  if jsonb_typeof(coalesce(_fields,'[]'::jsonb)) <> 'array' then
    raise exception '_fields must be a json array';
  end if;

  for f in select * from jsonb_array_elements(coalesce(_fields,'[]'::jsonb))
  loop
    v_reviewed := v_reviewed + 1;
    if coalesce((f->>'was_changed')::boolean, false) then v_changed := v_changed + 1; end if;

    insert into public.ai_field_corrections
      (tenant_id, flow, ref_id, field_path, ai_value, human_value, was_changed,
       field_confidence, is_clinical, created_by)
    values
      (v_tenant, _flow, _ref_id, coalesce(f->>'field_path','(unnamed)'),
       f->>'ai_value', f->>'human_value',
       coalesce((f->>'was_changed')::boolean, false),
       nullif(f->>'confidence','')::numeric,
       coalesce((f->>'is_clinical')::boolean, false),
       v_uid);
  end loop;

  -- A review with any corrected field is 'corrected', otherwise a clean 'approved' confirmation.
  v_action := case when v_changed > 0 then 'corrected' else 'approved' end;

  insert into public.ai_extraction_feedback
    (tenant_id, flow, action, confidence, notes, care_plan_id, created_by,
     fields_reviewed, fields_changed)
  values
    (v_tenant, _flow, v_action, _confidence,
     coalesce(_notes, case when v_changed > 0
        then format('%s of %s field(s) corrected on review', v_changed, v_reviewed) end),
     _ref_id, v_uid, v_reviewed, v_changed);

  return jsonb_build_object('action', v_action, 'fields_reviewed', v_reviewed, 'fields_changed', v_changed);
end; $function$
;

CREATE OR REPLACE FUNCTION public.record_participant_provider_choice(_recommendation_id uuid, _provider_id uuid, _method text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec public.sc_recommendations;
  v_is_participant boolean;
  v_is_coordinator boolean;
  v_offered boolean;
  v_affiliated boolean;
  v_method text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  v_is_participant := EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = v_rec.participant_id AND c.user_id = v_uid AND c.deleted_at IS NULL);

  -- The coordinating entity (active SC engagement) or tenant staff may record a reported choice.
  v_is_coordinator := EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id
    WHERE m.user_id = v_uid AND m.active
      AND pe.participant_id = v_rec.participant_id AND pe.service_kind = 'sc' AND pe.status = 'active'
  ) OR (
    public.get_user_tenant_id(v_uid) = v_rec.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role)
      OR public.has_role(v_uid,'company_admin'::app_role)
      OR public.has_role(v_uid,'platform_admin'::app_role))
  );

  IF NOT (v_is_participant OR v_is_coordinator) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The choice must be one of the options that were actually offered.
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rec.options) o
    WHERE (o->>'provider_id')::uuid = _provider_id
  ) INTO v_offered;
  IF NOT v_offered THEN
    RAISE EXCEPTION 'that provider was not one of the options offered to the participant';
  END IF;

  -- Choices are recorded once. Changing one is a new recommendation, not an edit — otherwise the
  -- audit trail can be rewritten after the fact.
  IF v_rec.participant_selected_provider_id IS NOT NULL THEN
    RAISE EXCEPTION 'a choice is already recorded for this recommendation';
  END IF;

  v_method := CASE
    WHEN v_is_participant THEN 'participant_portal'
    WHEN _method IS NOT NULL AND btrim(_method) <> '' THEN btrim(_method)
    ELSE 'recorded_by_coordinator'
  END;

  UPDATE public.sc_recommendations
  SET participant_selected_provider_id = _provider_id,
      participant_selected_at = now(),
      participant_selection_method = v_method
  WHERE id = _recommendation_id;

  v_affiliated := public.is_provider_affiliated(_provider_id);
  IF v_affiliated THEN
    INSERT INTO public.conflict_disclosures (
      tenant_id, participant_id, disclosure_type, provider_id, context_ref,
      disclosure_text, shown_at, acknowledged_at, acknowledged_via, created_by)
    VALUES (
      v_rec.tenant_id, v_rec.participant_id, 'affiliated_provider_selected', _provider_id,
      _recommendation_id,
      'The participant was shown that this provider is related to Protector & Care and selected it from '
        || COALESCE(jsonb_array_length(v_rec.options), 0) || ' options offered.',
      COALESCE(v_rec.disclosure_shown_at, now()), now(), v_method, v_uid);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'participant_provider_choice', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'provider_id', _provider_id,
                             'method', v_method, 'affiliated', v_affiliated));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.record_sc_audit_finding(_recommendation_id uuid, _finding text, _note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec public.sc_recommendations;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _finding NOT IN ('compliant','minor_issue','breach','not_assessable') THEN
    RAISE EXCEPTION 'finding must be compliant, minor_issue, breach or not_assessable';
  END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  -- An auditor reviews via their own audit_notes workflow and is read-only over operational data;
  -- letting a definer RPC write on their behalf would quietly undo that.
  IF public.current_user_is_auditor() THEN
    RAISE EXCEPTION 'auditors record findings through the audit notes workflow, not here'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT (
    public.has_role(v_uid,'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) = v_rec.tenant_id
        AND (public.has_role(v_uid,'company_admin'::app_role)
          OR public.has_role(v_uid,'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- A breach must be explained; "breach" with no reasoning is unusable in an audit.
  IF _finding IN ('breach','minor_issue')
     AND COALESCE(length(btrim(_note)),0) < 15 THEN
    RAISE EXCEPTION 'a % finding needs a note explaining what was wrong', _finding;
  END IF;

  UPDATE public.sc_recommendations
  SET audit_finding = _finding,
      audit_note = NULLIF(btrim(COALESCE(_note,'')), ''),
      audit_reviewed_at = now(),
      audit_reviewed_by = v_uid,
      sampled_for_audit = true
  WHERE id = _recommendation_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'sc_audit_finding_recorded', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'finding', _finding));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.record_service_agreement_signed(_agreement_id uuid, _file_path text, _file_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); a record; v_doc uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status not in ('draft','sent') then raise exception 'not_signable'; end if;
  if nullif(btrim(_file_path), '') is null or _file_path not like 'client-docs/' || a.tenant_id::text || '/' || a.client_id::text || '/%' then raise exception 'invalid_file_path'; end if;

  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status, uploaded_by)
  values (a.tenant_id, a.client_id, coalesce(nullif(btrim(_file_name), ''), 'Service agreement.pdf'), _file_path,
          'service_agreement', 'signed', v_uid::text)
  returning id into v_doc;
  update public.service_agreements set status = 'signed', signed_at = now(), signed_document_id = v_doc, updated_at = now()
   where id = a.id;
  -- A signed variation replaces the agreement it varies.
  if a.parent_id is not null then
    update public.service_agreements set status = 'superseded', updated_at = now() where id = a.parent_id and status = 'signed';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_signed', 'service_agreement', a.id, jsonb_build_object('document_id', v_doc));
  return jsonb_build_object('status', 'signed', 'document_id', v_doc);
end; $function$
;

CREATE OR REPLACE FUNCTION public.redeliver_webhook(_delivery uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  d public.webhook_deliveries;
begin
  select * into d from public.webhook_deliveries where id = _delivery;
  if d.id is null then raise exception 'delivery not found' using errcode = 'P0002'; end if;
  if v_uid is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) then
    raise exception 'not yours to redeliver' using errcode = '42501';
  end if;
  update public.webhook_deliveries
     set status = 'pending', next_attempt_at = now(), last_error = null
   where id = _delivery and status in ('failed', 'dead');
  -- Re-arm the endpoint if the breaker tripped.
  update public.webhook_endpoints
     set is_active = true, consecutive_failures = 0, disabled_reason = null
   where id = d.endpoint_id and is_active = false;
  return jsonb_build_object('queued', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.registration_workflow_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_out jsonb;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'programs', (
      select coalesce(jsonb_agg(x order by x->>'program'), '[]'::jsonb) from (
        select jsonb_build_object(
          'program', p,
          -- Auto-verification is impossible while this is 0; that is the single most important
          -- number on this whole surface.
          'register_rows', (select count(*) from public.provider_register pr where pr.program = p),
          'register_last_loaded', (select max(pr.imported_at) from public.provider_register pr where pr.program = p),
          'sources', (
            select coalesce(jsonb_agg(jsonb_build_object(
              'id', s.id, 'label', s.source_label,
              'url', s.url, 'configured', coalesce(nullif(btrim(s.url), ''), null) is not null,
              'format', s.format, 'is_active', s.is_active,
              'last_run_at', s.last_run_at, 'last_status', s.last_status,
              'last_error', s.last_error, 'last_rows', s.last_rows) order by s.source_label), '[]'::jsonb)
            from public.provider_register_sources s where s.program = p),
          'declared_registered',   (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered'),
          'verified',              (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered' and r.verified_at is not null),
          'awaiting_verification', (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered' and r.verified_at is null),
          'register_review',       (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.verification_method = 'register_review'),
          'under_umbrella',        (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'unregistered'),
          'not_declared',          (select count(*) from public.tenants t
                                     where not exists (select 1 from public.tenant_registrations r2
                                                        where r2.tenant_id = t.id and r2.program = p))
        ) as x
        from unnest(array['ndis','aged_care']) p
      ) s2
    ),
    'tenants_total', (select count(*) from public.tenants),
    'tenants_no_declaration_at_all', (
      select count(*) from public.tenants t
       where not exists (select 1 from public.tenant_registrations r where r.tenant_id = t.id)),
    'checked_at', now()
  ) into v_out;

  return v_out;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reject_pending_care_plan(_care_plan_id uuid, _notes text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  _tenant_id     uuid;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
  _extracted     jsonb;
begin
  if auth.uid() is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if _notes is null or length(trim(_notes)) < 3 then
    raise exception 'rejection_notes_required' using errcode = '22000';
  end if;

  select tenant_id, ai_extracted_data into _tenant_id, _extracted
  from public.care_plans where id = _care_plan_id;
  if _tenant_id is null then
    raise exception 'care_plan_not_found' using errcode = '02000';
  end if;
  if _tenant_id is distinct from _caller_tenant then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('company_admin','platform_admin','manager')
  ) into _has_role;
  if not _has_role then
    raise exception 'approver_role_required' using errcode = '42501';
  end if;

  update public.care_plans          set review_status = 'dismissed' where id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_goals     set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_supports  set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.funding_buckets     set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';

  -- Cancel the draft shifts the upload generated for this un-reviewed plan, so the roster-gap
  -- suggester stops nagging about them and nobody can roster a real worker onto a dismissed
  -- extraction's ghost shift. Drafts were never committed, so no funding release is needed.
  update public.client_shifts
  set status = 'cancelled', updated_at = now()
  where care_plan_id = _care_plan_id and status = 'draft';

  insert into public.agent_memory (
    tenant_id, agent_id, memory_type, content, category, confidence
  )
  select
    _tenant_id, a.id, 'outcome',
    jsonb_build_object(
      'flow', 'care_plan_extraction', 'admin_action', 'rejected', 'admin_notes', _notes,
      'extracted_keys', (select jsonb_agg(k) from jsonb_object_keys(coalesce(_extracted, '{}'::jsonb)) k)
    ),
    'extraction_quality', 0.1
  from public.agents a
  where a.tenant_id = _tenant_id and a.type = 'buyer' and a.status = 'active'
  limit 1;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (
    _tenant_id, auth.uid(),
    'care_plan_rejected', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'dismissed', 'notes', _notes)
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reject_pending_hcp_prices(_ids uuid[], _notes text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _updated int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth_required' USING ERRCODE='42501'; END IF;
  IF _notes IS NULL OR length(trim(_notes)) < 3 THEN
    RAISE EXCEPTION 'rejection_notes_required' USING ERRCODE='22000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role IN ('company_admin','platform_admin')
  ) THEN
    RAISE EXCEPTION 'admin_role_required' USING ERRCODE='42501';
  END IF;
  IF _caller_tenant IS NULL THEN RAISE EXCEPTION 'no_tenant' USING ERRCODE='42501'; END IF;

  UPDATE public.hcp_price_guide
  SET review_status = 'dismissed', is_active = false, updated_at = now()
  WHERE id = ANY(_ids)
    AND tenant_id = _caller_tenant
    AND review_status = 'pending_review';
  GET DIAGNOSTICS _updated = ROW_COUNT;

  INSERT INTO public.agent_memory (
    tenant_id, agent_id, memory_type, content, category, confidence
  )
  SELECT _caller_tenant, a.id, 'outcome',
         jsonb_build_object('flow','hcp_price_extraction','admin_action','rejected','notes', _notes, 'count', _updated),
         'extraction_quality', 0.1
  FROM public.agents a
  WHERE a.tenant_id = _caller_tenant AND a.type = 'buyer' AND a.status='active'
  LIMIT 1;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  SELECT _caller_tenant, auth.uid(), 'hcp_prices_rejected', 'hcp_price_guide', id,
         jsonb_build_object('review_status', 'dismissed', 'notes', _notes)
  FROM public.hcp_price_guide WHERE id = ANY(_ids) AND tenant_id = _caller_tenant;

  RETURN _updated;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.request_service_change(_client_id uuid, _request_type text, _requested_value text, _rationale text DEFAULT NULL::text, _estimated_cost numeric DEFAULT NULL::numeric, _category_code text DEFAULT NULL::text, _support_category text DEFAULT NULL::text, _current_value text DEFAULT NULL::text, _urgency text DEFAULT 'routine'::text, _requester_relationship text DEFAULT 'staff'::text, _care_plan_id uuid DEFAULT NULL::uuid, _estimated_period text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_id uuid; v_instance uuid; v_name text;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_requested_value), '') = '' then
    raise exception 'say what is being asked for' using errcode='22023';
  end if;

  insert into public.service_change_requests (
    tenant_id, client_id, care_plan_id, request_type, support_category, category_code,
    current_value, requested_value, estimated_cost, estimated_period, rationale, urgency,
    requested_by, requester_relationship, status)
  values (
    v_tenant, _client_id, _care_plan_id, _request_type, _support_category, _category_code,
    _current_value, btrim(_requested_value), _estimated_cost, _estimated_period, _rationale,
    coalesce(_urgency,'routine'), auth.uid(), coalesce(_requester_relationship,'staff'), 'submitted')
  returning id into v_id;

  -- Route it through the approval engine, amount-gated on the estimate. If the tenant has not
  -- defined a workflow for this entity type, start_approval_workflow returns null and the request
  -- simply waits for a manual decision — the engine is additive, never a prerequisite.
  select name into v_name from public.clients where id = _client_id;
  begin
    v_instance := public.start_approval_workflow(
      'service_change_request', v_id,
      format('%s — %s', coalesce(v_name,'participant'), replace(_request_type,'_',' ')),
      coalesce(_estimated_cost, 0));
    if v_instance is not null then
      update public.service_change_requests
         set approval_instance_id = v_instance, status = 'under_review' where id = v_id;
    end if;
  exception when others then
    -- A missing or misconfigured workflow must not lose the request.
    raise warning 'approval workflow did not start for change request %: %', v_id, sqlerrm;
  end;

  return v_id;
end $function$
;

CREATE OR REPLACE FUNCTION public.resolve_shift_engagement(_shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare s record; v_plan uuid; v_n int; v_seg text;
begin
  select cs.id, cs.client_id, cs.care_plan_id, cs.shift_date, coalesce(cs.segment,'ndis') as segment
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then
    return jsonb_build_object('resolved', false, 'reason', 'shift_not_found');
  end if;

  -- (a) Explicit binding wins, provided it really is this client's engagement.
  if s.care_plan_id is not null then
    select cp.id into v_plan from public.care_plans cp
     where cp.id = s.care_plan_id and cp.client_id = s.client_id;
    if v_plan is not null then
      return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'shift.care_plan_id');
    end if;
    return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_for_client');
  end if;

  -- (b) Otherwise: the client's engagement(s) of the SAME programme covering the service date.
  v_seg := case when s.segment in ('aged_care','agedcare','hcp','sah') then 'aged_care' else s.segment end;
  select count(*) into v_n
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date;

  if v_n = 0 then
    return jsonb_build_object('resolved', false, 'reason', 'no_engagement_for_service_date');
  elsif v_n > 1 then
    -- Never guess between concurrent engagements — the operator must bind the shift explicitly.
    return jsonb_build_object('resolved', false, 'reason', 'ambiguous_engagement', 'candidates', v_n);
  end if;

  select cp.id into v_plan
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date;
  return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'derived_from_segment_and_date');
end; $function$
;

CREATE OR REPLACE FUNCTION public.respond_to_group_invite(_group_id uuid, _accept boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; n int;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);

  -- Only the INVITED tenant may answer for itself. This is the consent gate.
  update public.tenant_group_members
     set status = case when _accept then 'active' else 'declined' end,
         responded_by = v_uid, responded_at = now()
   where group_id = _group_id and tenant_id = v_tenant and status in ('invited','declined');
  get diagnostics n = row_count;
  if n = 0 then raise exception 'no pending invitation for your organisation' using errcode='P0002'; end if;

  return jsonb_build_object('status', case when _accept then 'active' else 'declined' end);
end; $function$
;

CREATE OR REPLACE FUNCTION public.review_manual_timesheet(_entry_id uuid, _approve boolean, _client_id uuid DEFAULT NULL::uuid, _note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare m public.timesheet_manual_entries; v_tz text; v_in timestamptz; v_att uuid; v_client uuid; v_uid uuid;
begin
  select * into m from public.timesheet_manual_entries where id = _entry_id for update;
  if m.id is null then raise exception 'entry not found'; end if;
  if m.tenant_id <> public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  if m.status <> 'pending' then raise exception 'already reviewed'; end if;
  if m.employee_id = public.my_employee_id() then raise exception 'you cannot review your own entry'; end if;
  if not _approve then
    update public.timesheet_manual_entries set status = 'declined', reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  else
    v_client := coalesce(m.client_id, _client_id);
    if v_client is null then raise exception 'choose the client this time was worked for'; end if;
    if not exists (select 1 from public.clients c where c.id = v_client and c.tenant_id = m.tenant_id) then raise exception 'client not found'; end if;
    v_tz := public.tenant_tz(m.tenant_id);
    v_in := (m.work_date + m.start_time) at time zone v_tz;
    -- The manager's approval covers any time beyond the roster.
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, recorded_hours,
                                          overrun_approved_by, overrun_approved_at, notes)
    values (m.tenant_id, v_client, m.employee_id, m.shift_id, v_in, v_in + make_interval(secs => (m.hours * 3600)::int), m.hours, m.hours,
            auth.uid(), now(),
            'Manual timesheet entry approved' || coalesce(' — ' || nullif(btrim(_note), ''), ''))
    returning id into v_att;
    update public.timesheet_manual_entries set status = 'approved', client_id = v_client, attendance_id = v_att,
           reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (m.tenant_id, auth.uid(), case when _approve then 'manual_timesheet_approved' else 'manual_timesheet_declined' end,
          'timesheet_manual_entry', m.id, jsonb_build_object('hours', m.hours, 'work_date', m.work_date, 'attendance_id', v_att));
  select user_id into v_uid from public.employees where id = m.employee_id;
  if v_uid is not null then
    perform public._notify_user(m.tenant_id, v_uid, case when _approve then 'Timesheet entry approved' else 'Timesheet entry declined' end,
      to_char(m.work_date, 'Dy DD Mon') || ' ' || to_char(m.start_time, 'HH24:MI') || '–' || to_char(m.end_time, 'HH24:MI')
        || coalesce(' — ' || nullif(btrim(_note), ''), ''), case when _approve then 'success' else 'warning' end, '/worker');
  end if;
  return v_att;
end; $function$
;

CREATE OR REPLACE FUNCTION public.revoke_client_consent(_consent_id uuid, _reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_revoked timestamptz;
begin
  if coalesce(btrim(_reason), '') = '' then
    raise exception 'a withdrawal needs a reason' using errcode = '22023';
  end if;

  select tenant_id, revoked_at into v_tenant, v_revoked
    from public.client_consents where id = _consent_id;
  if v_tenant is null then
    raise exception 'consent not found' using errcode = '42704';
  end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Idempotent but not silently so: re-revoking would overwrite the original actor and timestamp,
  -- which is precisely the history this table exists to protect.
  if v_revoked is not null then
    raise exception 'this consent was already withdrawn on %', v_revoked using errcode = '22023';
  end if;

  update public.client_consents
     set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = _reason
   where id = _consent_id;
end $function$
;

CREATE OR REPLACE FUNCTION public.run_plan_review_triggers()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare p record; v_burn jsonb; v_due int := 0; v_early int := 0;
begin
  for p in
    select cp.id, cp.tenant_id, cp.client_id, cp.plan_end_date, c.name
      from public.care_plans cp join public.clients c on c.id = cp.client_id
     where coalesce(cp.review_status, 'active') = 'active' and coalesce(cp.status, 'active') = 'active'
       and cp.plan_end_date is not null and cp.plan_end_date >= current_date
       and not exists (select 1 from public.plan_reviews r where r.care_plan_id = cp.id and r.status not in ('closed','suggested'))
  loop
    if p.plan_end_date - current_date <= 60 then
      -- once per plan end: a review already opened (or closed) in this 60-day window counts
      continue when exists (select 1 from public.plan_reviews r where r.care_plan_id = p.id and r.status <> 'suggested'
                              and r.created_at::date >= p.plan_end_date - 60);
      -- a suggested review becomes the real one
      update public.plan_reviews set status = 'preparing', reason = 'due_60', evidence = public._build_plan_review_evidence(p.id),
             evidence_built_at = now(), updated_at = now()
       where care_plan_id = p.id and status = 'suggested';
      if not found then
        insert into public.plan_reviews (tenant_id, client_id, care_plan_id, reason, status, plan_end_date, evidence, evidence_built_at)
        values (p.tenant_id, p.client_id, p.id, 'due_60', 'preparing', p.plan_end_date, public._build_plan_review_evidence(p.id), now());
      end if;
      perform public._notify_tenant_managers(p.tenant_id, 'Plan review due',
        format('%s’s plan ends %s. The evidence pack is ready to check.', p.name, to_char(p.plan_end_date, 'DD Mon YYYY')),
        'info', '/client-management?tab=plan_reviews');
      v_due := v_due + 1;
    else
      -- early-review suggestion at most once per 90 days
      continue when exists (select 1 from public.plan_reviews r where r.care_plan_id = p.id
                              and (r.status <> 'closed' or r.created_at > now() - interval '90 days'));
      v_burn := public._plan_burn(p.id);
      if (v_burn->>'pace')::numeric >= 1.25 and (v_burn->>'elapsed_pct')::numeric >= 25 then
        insert into public.plan_reviews (tenant_id, client_id, care_plan_id, reason, status, plan_end_date)
        values (p.tenant_id, p.client_id, p.id, 'burn_rate', 'suggested', p.plan_end_date);
        perform public._notify_tenant_managers(p.tenant_id, 'Early plan review suggested',
          format('%s is spending at %s× plan pace — funds run out around %s, before the plan ends %s.',
                 p.name, v_burn->>'pace', coalesce(to_char((v_burn->>'exhausts_on')::date, 'DD Mon YYYY'), 'early'),
                 to_char(p.plan_end_date, 'DD Mon YYYY')),
          'warning', '/client-management?tab=plan_reviews');
        v_early := v_early + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('due', v_due, 'early', v_early);
end; $function$
;

CREATE OR REPLACE FUNCTION public.sah_carryover(_client_id uuid, _from_quarter_start date, _to_quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_alloc numeric; v_spent numeric; v_committed numeric;
  v_unspent numeric; v_qbudget numeric; v_cap numeric; v_carry numeric;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant <> public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT allocated_amount, spent_amount, committed_amount INTO v_alloc, v_spent, v_committed
    FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _from_quarter_start;
  IF v_alloc IS NULL THEN RAISE EXCEPTION 'No SaH service budget found for the % quarter', _from_quarter_start; END IF;

  v_unspent := GREATEST(0, v_alloc - COALESCE(v_spent,0) - COALESCE(v_committed,0));

  -- Quarterly budget = the from-quarter service + care-management allocation.
  SELECT COALESCE(SUM(allocated_amount),0) INTO v_qbudget FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND effective_from = _from_quarter_start;
  v_cap := GREATEST(1000, round(v_qbudget * 0.10, 2));
  v_carry := LEAST(v_unspent, v_cap);

  UPDATE public.funding_buckets SET allocated_amount = allocated_amount + v_carry, updated_at = now()
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _to_quarter_start;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provision the % quarter (provision_sah_quarter_budget) before running carryover', _to_quarter_start;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_carryover', 'clients', _client_id,
          jsonb_build_object('from_quarter', _from_quarter_start, 'to_quarter', _to_quarter_start,
                             'unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry)));

  RETURN jsonb_build_object('unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sample_sc_recommendations_for_audit(_period_start date DEFAULT NULL::date, _period_end date DEFAULT NULL::date, _baseline_pct numeric DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_start date := COALESCE(_period_start, date_trunc('month', current_date - interval '1 month')::date);
  v_end   date := COALESCE(_period_end, (date_trunc('month', current_date)::date - 1));
  v_targeted int := 0; v_baseline int := 0;
  v_pool int; v_have int; v_want int := 0; v_short int;
BEGIN
  -- Exhaustive over risk signals.
  -- NOTE the COALESCE on ai_quality_verdict: it is NULL whenever the optional AI reasoning check
  -- did not run (the normal case), and `NULL IN (...)` is NULL, not false. Untreated, that makes
  -- the NOT(...) baseline predicate below NULL for every clean record and silently empties the
  -- pool — which looks exactly like a quiet month rather than a broken query.
  WITH flagged AS (
    UPDATE public.sc_recommendations r
    SET sampled_for_audit = true
    WHERE r.created_at::date BETWEEN v_start AND v_end
      AND NOT COALESCE(r.sampled_for_audit, false)
      AND r.audit_finding IS NULL
      AND (
        (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
        OR r.participant_selected_provider_id IS NULL
        OR (r.participant_selected_provider_id IS NOT NULL
            AND public.is_provider_affiliated(r.participant_selected_provider_id))
        OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
      )
    RETURNING 1
  ) SELECT count(*) INTO v_targeted FROM flagged;

  -- The non-targeted population for this period, and how much of it is already sampled.
  SELECT count(*), count(*) FILTER (WHERE COALESCE(r.sampled_for_audit,false))
  INTO v_pool, v_have
  FROM public.sc_recommendations r
  WHERE r.created_at::date BETWEEN v_start AND v_end
    AND NOT (
      (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
      OR r.participant_selected_provider_id IS NULL
      OR (r.participant_selected_provider_id IS NOT NULL
          AND public.is_provider_affiliated(r.participant_selected_provider_id))
      OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
    );

  IF v_pool > 0 THEN
    -- The baseline is a TARGET SIZE for the period, not a fresh slice per run. Each run tops up only
    -- the shortfall, so repeated runs cannot grow the sample — that size is the denominator behind
    -- any "we reviewed X% and found Y" statement.
    v_want  := GREATEST(1, ceil(v_pool * COALESCE(_baseline_pct,10) / 100.0)::int);
    v_short := GREATEST(0, v_want - v_have);
    IF v_short > 0 THEN
      WITH picked AS (
        SELECT r.id FROM public.sc_recommendations r
        WHERE r.created_at::date BETWEEN v_start AND v_end
          AND NOT COALESCE(r.sampled_for_audit, false)
          AND r.audit_finding IS NULL
          AND NOT (
            (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
            OR r.participant_selected_provider_id IS NULL
            OR (r.participant_selected_provider_id IS NOT NULL
                AND public.is_provider_affiliated(r.participant_selected_provider_id))
            OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
          )
        ORDER BY random()
        LIMIT v_short
      ), bumped AS (
        UPDATE public.sc_recommendations r
        SET sampled_for_audit = true
        FROM picked WHERE r.id = picked.id
        RETURNING 1
      ) SELECT count(*) INTO v_baseline FROM bumped;
    END IF;
  END IF;

  RETURN jsonb_build_object('period_start', v_start, 'period_end', v_end,
    'targeted', v_targeted, 'baseline_added', v_baseline,
    'baseline_target', v_want, 'baseline_pool', v_pool, 'run_at', now());
END;
$function$
;

CREATE OR REPLACE FUNCTION public.set_ai_connection(_provider text, _endpoint_url text DEFAULT NULL::text, _model text DEFAULT NULL::text, _api_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_key text;
  v_enc bytea;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required to configure an AI connection'
      using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant' using errcode = '42501'; end if;

  if _provider not in ('anthropic', 'openai', 'mcp_endpoint', 'ollama') then
    raise exception 'unsupported provider: %', _provider using errcode = '22023';
  end if;
  if _provider in ('mcp_endpoint', 'ollama') and coalesce(btrim(_endpoint_url), '') = '' then
    raise exception 'this provider needs an endpoint URL' using errcode = '22023';
  end if;
  if coalesce(btrim(_endpoint_url), '') <> '' and _endpoint_url !~* '^https://' then
    -- https only: the key travels over this connection.
    raise exception 'endpoint URL must be https' using errcode = '22023';
  end if;

  -- An empty key on update means "keep the existing one", so rotating the model or endpoint does not
  -- force the operator to re-enter their secret.
  if coalesce(btrim(_api_key), '') <> '' then
    v_key := public._pii_key();
    v_enc := pgp_sym_encrypt(btrim(_api_key), v_key);
  else
    select api_key_enc into v_enc from public.tenant_ai_connections where tenant_id = v_tenant;
  end if;

  if _provider in ('anthropic', 'openai') and v_enc is null then
    raise exception 'this provider needs an API key' using errcode = '22023';
  end if;

  insert into public.tenant_ai_connections
    (tenant_id, provider, endpoint_url, model, api_key_enc, is_active, created_by, verified_at, last_error)
  values
    (v_tenant, _provider, nullif(btrim(coalesce(_endpoint_url, '')), ''), nullif(btrim(coalesce(_model, '')), ''),
     v_enc, true, v_uid, null, null)
  on conflict (tenant_id) do update set
    provider = excluded.provider,
    endpoint_url = excluded.endpoint_url,
    model = excluded.model,
    api_key_enc = excluded.api_key_enc,
    is_active = true,
    -- Changing the connection invalidates any previous verification; it has not been proven to work.
    verified_at = null,
    last_error = null,
    updated_at = now();

  return jsonb_build_object('connected', true, 'provider', _provider, 'verified', false);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.set_engagement_classification(_care_plan_id uuid, _program text, _management_type text DEFAULT NULL::text, _hcp_level integer DEFAULT NULL::integer, _sah_classification integer DEFAULT NULL::integer, _support_coordination_level integer DEFAULT NULL::integer, _status text DEFAULT 'active'::text, _effective_from date DEFAULT CURRENT_DATE, _reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_client uuid; v_key text;
        v_next int; v_cur public.engagement_classifications; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select cp.tenant_id, cp.client_id into v_tenant, v_client
  from public.care_plans cp where cp.id = _care_plan_id;
  if v_tenant is null then raise exception 'care plan not found'; end if;
  if not (v_tenant = public.get_user_tenant_id(v_uid) and public.is_tenant_staff(v_uid)) then
    raise exception 'not_authorised';
  end if;
  if _status not in ('pending','active') then
    raise exception 'status must be pending or active (superseded is set automatically)';
  end if;

  v_key := public.classification_config_key(_program, _management_type);
  -- An NDIS engagement with an unknown management type cannot be routed. Record it as PENDING
  -- against the plan-managed key (the route that never auto-lodges to the NDIA) rather than
  -- inventing a route; `claimable` stays false until a human confirms the real type.
  if v_key is null then
    v_key := 'ndis.plan_managed';
    _status := 'pending';
    _reason := coalesce(_reason || ' | ', '') || 'management type unknown at capture — pending until confirmed';
  end if;

  select * into v_cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null;

  -- No-op if nothing material changed (keeps the version history meaningful).
  if v_cur.id is not null
     and v_cur.config_key = v_key
     and coalesce(v_cur.management_type,'') = coalesce(_management_type,'')
     and coalesce(v_cur.hcp_level,-1) = coalesce(_hcp_level,-1)
     and coalesce(v_cur.sah_classification,-1) = coalesce(_sah_classification,-1)
     and coalesce(v_cur.support_coordination_level,-1) = coalesce(_support_coordination_level,-1)
     and v_cur.status = _status then
    return v_cur.id;
  end if;

  if v_cur.id is not null then
    update public.engagement_classifications
       set effective_to = greatest(_effective_from - 1, effective_from),
           status = 'superseded'
     where id = v_cur.id;
  end if;

  select coalesce(max(version),0) + 1 into v_next
    from public.engagement_classifications where care_plan_id = _care_plan_id;

  insert into public.engagement_classifications
    (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
     hcp_level, sah_classification, support_coordination_level, status, effective_from, reason, created_by)
  values
    (v_tenant, _care_plan_id, v_client, v_next, v_key,
     case when v_key like 'aged_care.%' then 'aged_care' else 'ndis' end,
     _management_type, _hcp_level, _sah_classification, _support_coordination_level,
     _status, _effective_from, _reason, v_uid)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'engagement_classification_set', 'care_plan', _care_plan_id,
          jsonb_build_object('classification_id', v_id, 'version', v_next, 'config_key', v_key,
                             'status', _status, 'effective_from', _effective_from, 'reason', _reason));
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.set_participant_engagement(_participant_id uuid, _entity_id uuid, _service_kind text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_etype text; v_estatus text; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _service_kind NOT IN ('pm','sc') THEN RAISE EXCEPTION 'invalid service_kind'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _participant_id AND c.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'participant not in tenant'; END IF;
  SELECT entity_type, status INTO v_etype, v_estatus FROM public.business_entities WHERE id = _entity_id AND tenant_id = v_tenant;
  IF v_etype IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;
  IF v_estatus <> 'active' THEN RAISE EXCEPTION 'entity not active'; END IF;
  IF (_service_kind = 'pm' AND v_etype <> 'plan_management') OR (_service_kind = 'sc' AND v_etype <> 'support_coordination') THEN
    RAISE EXCEPTION 'entity type does not match service kind';
  END IF;
  UPDATE public.participant_engagements SET status = 'ended', ended_at = now()
    WHERE participant_id = _participant_id AND service_kind = _service_kind AND status = 'active';
  INSERT INTO public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, chosen_by)
  VALUES (v_tenant, _participant_id, _entity_id, _service_kind, v_uid) RETURNING id INTO v_id;
  RETURN v_id;
END; $function$
;

CREATE OR REPLACE FUNCTION public.set_provider_register_source(_program text, _source_label text, _url text, _format text DEFAULT 'csv'::text, _is_active boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if _program not in ('ndis','aged_care') then
    raise exception 'invalid program: %', _program using errcode = '22023';
  end if;
  if _format not in ('csv','xlsx') then
    raise exception 'invalid format: %', _format using errcode = '22023';
  end if;
  -- Refuse to activate a source with no URL: that is exactly the state that made the whole
  -- automation silently inert.
  if _is_active and coalesce(btrim(_url), '') = '' then
    raise exception 'cannot activate a source with no url' using errcode = '22023';
  end if;
  if coalesce(btrim(_url), '') <> '' and _url !~* '^https?://' then
    raise exception 'url must be http(s)' using errcode = '22023';
  end if;

  insert into public.provider_register_sources (program, source_label, url, format, is_active)
  values (_program, _source_label, btrim(coalesce(_url,'')), _format, _is_active)
  on conflict (program, source_label) do update
    set url = excluded.url, format = excluded.format,
        is_active = excluded.is_active, updated_at = now();
end;
$function$
;

CREATE OR REPLACE FUNCTION public.set_tenant_registration(_program text, _status text, _registration_number text DEFAULT NULL::text, _tenant_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_platform_tenant uuid; v_is_platform boolean;
        v_verified_at timestamptz; v_verified_by uuid; v_umbrella uuid; v_method text; v_match jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _program NOT IN ('ndis','aged_care') THEN RAISE EXCEPTION 'invalid program'; END IF;
  IF _status NOT IN ('registered','unregistered') THEN RAISE EXCEPTION 'invalid status'; END IF;

  v_is_platform := public.has_role(v_uid,'platform_admin'::app_role);
  IF v_is_platform THEN
    v_tenant := COALESCE(_tenant_id, public.get_user_tenant_id(v_uid));
  ELSIF public.has_role(v_uid,'company_admin'::app_role) THEN
    v_tenant := public.get_user_tenant_id(v_uid);
    IF _tenant_id IS NOT NULL AND _tenant_id <> v_tenant THEN RAISE EXCEPTION 'not authorised for that tenant'; END IF;
  ELSE
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'no tenant'; END IF;

  SELECT id INTO v_platform_tenant FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;

  IF _status = 'registered' THEN
    IF COALESCE(btrim(_registration_number),'') = '' THEN
      RAISE EXCEPTION 'a registration number is required for a registered provider';
    END IF;
    v_match := public._register_match(_program, _registration_number);
    IF v_is_platform THEN
      -- PRTCAS is authoritative.
      v_verified_at := now(); v_verified_by := v_uid; v_umbrella := NULL; v_method := 'platform_admin';
    ELSIF (v_match->>'found')::boolean AND (v_match->>'status') = 'registered' THEN
      -- Number matches a currently-registered provider in the official register → auto-verify.
      v_verified_at := now(); v_verified_by := NULL; v_umbrella := NULL; v_method := 'register_auto';
    ELSE
      -- No register match (or register not loaded) → pending PRTCAS review, under umbrella meanwhile.
      v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant; v_method := NULL;
    END IF;
  ELSE
    v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant; v_method := NULL; v_match := NULL;
  END IF;

  INSERT INTO public.tenant_registrations (tenant_id, program, status, registration_number, umbrella_tenant_id, verified_at, verified_by, verification_method, register_match)
  VALUES (v_tenant, _program, _status, NULLIF(btrim(_registration_number),''), v_umbrella, v_verified_at, v_verified_by, v_method, v_match)
  ON CONFLICT (tenant_id, program) DO UPDATE
    SET status = EXCLUDED.status, registration_number = EXCLUDED.registration_number,
        umbrella_tenant_id = EXCLUDED.umbrella_tenant_id,
        verified_at = EXCLUDED.verified_at, verified_by = EXCLUDED.verified_by,
        verification_method = EXCLUDED.verification_method, register_match = EXCLUDED.register_match,
        updated_at = now();
END; $function$
;

CREATE OR REPLACE FUNCTION public.start_approval_workflow(_entity_type text, _entity_id uuid, _subject text DEFAULT NULL::text, _amount numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_wf record; v_steps jsonb; v_sla int; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_wf FROM public.approval_workflows
   WHERE tenant_id = v_tenant AND entity_type = _entity_type AND active
     AND jsonb_array_length(steps) > 0
   ORDER BY created_at DESC LIMIT 1;
  IF v_wf.id IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(s ORDER BY ord), '[]'::jsonb) INTO v_steps
  FROM jsonb_array_elements(v_wf.steps) WITH ORDINALITY AS t(s, ord)
  WHERE _amount IS NULL
     OR ((NULLIF(s->>'min_amount','') IS NULL OR _amount >= (s->>'min_amount')::numeric)
     AND (NULLIF(s->>'max_amount','') IS NULL OR _amount <= (s->>'max_amount')::numeric));
  IF jsonb_array_length(v_steps) = 0 THEN RETURN NULL; END IF;
  v_sla := NULLIF(v_steps->0->>'sla_hours','')::int;
  INSERT INTO public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, subject, steps, current_step, status, history, sla_deadline, created_by)
  VALUES (v_tenant, v_wf.id, _entity_type, _entity_id, _subject, v_steps, 0, 'pending',
    jsonb_build_array(jsonb_build_object('event','started','by',v_uid,'at',now())),
    CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE NULL END, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $function$
;

CREATE OR REPLACE FUNCTION public.tenant_plan_set_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- tenants.plan is the subscription_plan enum; cast to the text-param helper.
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    NEW.max_modules := public.plan_max_modules(NEW.plan::text);
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_attendance_roster_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare b record; v_cap numeric;
begin
  if new.shift_id is null then return new; end if;
  select * into b from public._shift_bounds(new.shift_id);
  if b.starts_at is null then return new; end if;

  -- Check-in window: from 2 hours before the rostered start to 2 hours after the rostered end.
  if tg_op = 'INSERT' and new.check_in is not null
     and (new.check_in < b.starts_at - interval '2 hours' or new.check_in > b.ends_at + interval '2 hours') then
    raise exception 'outside_shift_window'
      using hint = 'Check-in is open from 2 hours before the shift starts until 2 hours after it ends.';
  end if;

  -- Hours cap: up to 30 minutes over the roster is accepted as-is; anything more is held at the
  -- rostered length until a manager approves the overrun (approve_hours_overrun). The worker's
  -- recorded figure is kept, and the manager is alerted.
  if new.worked_hours is not null and new.overrun_approved_at is null and b.rostered_hours > 0 then
    v_cap := b.rostered_hours + 0.5;
    if new.worked_hours > v_cap then
      new.recorded_hours := new.worked_hours;
      new.worked_hours := b.rostered_hours;
      begin
        perform public._raise_shift_alert(new.tenant_id, new.shift_id, new.client_id, new.employee_id,
          'hours_over_roster', 'medium', 'Hours over the roster — approval needed',
          format('Recorded %s h against a %s h roster. Billing and pay use %s h until a manager approves the extra time.',
                 new.recorded_hours, b.rostered_hours, b.rostered_hours));
      exception when others then null;
      end;
    end if;
  end if;
  return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.tg_audit_logs_chain()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_prev record;
begin
  -- NEVER throw: audit writes ride inside money/compliance transactions and
  -- a chain hiccup must not abort them. Failure = NULL hashes, which the
  -- verifier surfaces as unhashed rows.
  begin
    if new.tenant_id is null then return new; end if;
    perform pg_advisory_xact_lock(hashtextextended('audit_chain:' || new.tenant_id::text, 42));
    select chain_seq, entry_hash into v_prev
      from public.audit_logs
     where tenant_id = new.tenant_id and chain_seq is not null
     order by chain_seq desc limit 1;
    new.chain_seq := coalesce(v_prev.chain_seq, 0) + 1;
    new.prev_hash := v_prev.entry_hash;  -- null for the genesis entry
    new.created_at := coalesce(new.created_at, now());
    new.entry_hash := public.audit_entry_hash(
      v_prev.entry_hash, new.tenant_id, new.action, new.entity_type,
      new.entity_id, new.new_data, new.created_at);
  exception when others then
    new.chain_seq := null; new.prev_hash := null; new.entry_hash := null;
  end;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_audit_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tenant_id uuid;
  _entity_id uuid;
  _old jsonb := NULL;
  _new jsonb := NULL;
  _action text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    _action := 'deleted';
    _old := to_jsonb(OLD);
    BEGIN _tenant_id := (OLD).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN OLD; END;
    BEGIN _entity_id := (OLD).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  ELSIF TG_OP = 'UPDATE' THEN
    _action := 'updated';
    _old := to_jsonb(OLD);
    _new := to_jsonb(NEW);
    BEGIN _tenant_id := (NEW).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN NEW; END;
    BEGIN _entity_id := (NEW).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  ELSE
    _action := 'created';
    _new := to_jsonb(NEW);
    BEGIN _tenant_id := (NEW).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN NEW; END;
    BEGIN _entity_id := (NEW).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  END IF;

  BEGIN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_data, new_data
    ) VALUES (
      _tenant_id, auth.uid(), _action, TG_TABLE_NAME, _entity_id, _old, _new
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'tg_audit_row failed for table % op %: % %',
      TG_TABLE_NAME, TG_OP, SQLERRM, SQLSTATE;
  END;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_block_auditor_writes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if auth.uid() is null then return null; end if;   -- service role, cron, migrations
  if tg_table_name in ('profiles', 'user_roles')
     and coalesce(current_setting('protectorcare.auditor_self_service', true), '') = 'on' then
    return null;
  end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: Tier 1 auditor access is read-only — % cannot be changed', tg_table_name
      using errcode = '42501';
  end if;
  return null;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_breach_clocks()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_days int;
begin
  if tg_op = 'INSERT' then
    select coalesce(breach_assessment_days, 30) into v_days
      from public.privacy_config where tenant_id = new.tenant_id;
    -- Measured from DISCOVERY, so a file opened late does not buy extra time.
    new.assessment_due_at := coalesce(new.assessment_due_at,
                                      new.discovered_at + make_interval(days => coalesce(v_days, 30)));
    new.reference := coalesce(new.reference,
      'DB-' || to_char(new.discovered_at, 'YYYYMM') || '-' || upper(substr(replace(new.id::text,'-',''), 1, 6)));
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_bridge_privacy_complaint()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_acting boolean; v_when date; v_anon boolean;
begin
  if new.form_type::text <> 'privacy_complaint' then return new; end if;

  if exists (select 1 from public.privacy_complaints
              where tenant_id = new.tenant_id
                and oaic_reference is null
                and what_happened = coalesce(nullif(btrim(new.payload->>'what_happened'),''), '(not stated)')
                and received_at = new.created_at) then
    return new;
  end if;

  v_acting := lower(coalesce(new.payload->>'acting_for_individual','no')) in ('yes','true','1');
  begin
    v_when := nullif(btrim(new.payload->>'occurred_on'),'')::date;
  exception when others then v_when := null; end;

  -- No contact details means anonymous. The table refuses a named complaint with no way to reply, so
  -- this must be derived rather than trusted from the form.
  v_anon := coalesce(nullif(btrim(new.payload->>'email'),''), '') = ''
        and coalesce(nullif(btrim(new.payload->>'phone'),''), '') = '';

  insert into public.privacy_complaints (
    tenant_id, what_happened, complainant_name, complainant_email, complainant_phone,
    is_anonymous, acting_for_individual, information_involved, occurred_on, desired_outcome,
    received_at)
  values (
    new.tenant_id,
    coalesce(nullif(btrim(new.payload->>'what_happened'),''), '(not stated)'),
    nullif(btrim(new.payload->>'name'),''),
    nullif(btrim(new.payload->>'email'),''),
    nullif(btrim(new.payload->>'phone'),''),
    v_anon, v_acting,
    nullif(btrim(new.payload->>'information_involved'),''),
    v_when,
    nullif(btrim(new.payload->>'desired_outcome'),''),
    new.created_at);

  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_bridge_shift_compliance_incidents()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_ch record;
  v_new_id uuid;
  v_created int := 0;
  v_shift record;
begin
  -- Only bridge once the completion is actually recorded.
  if new.client_id is null then return new; end if;

  select cs.shift_date, cs.employee_id into v_shift
  from public.client_shifts cs where cs.id = new.shift_id;

  for v_ch in
    select * from (values
      ('general',       coalesce(new.has_incident, false),            new.incident_description,        'other'),
      ('behavioural',   coalesce(new.incident_behavioural, false),    new.incident_behavioural_desc,   'behavioural'),
      ('medication',    coalesce(new.incident_medication, false),     new.incident_medication_desc,    'medication'),
      ('environmental', coalesce(new.incident_environmental, false),  new.incident_environmental_desc, 'environmental')
    ) as t(channel, flagged, descr, incident_type)
  loop
    continue when not v_ch.flagged;
    -- Idempotent: skip if this channel already produced an incident for this record.
    continue when exists (
      select 1 from public.incidents i
      where i.source_compliance_record_id = new.id and i.source_channel = v_ch.channel);

    begin
      insert into public.incidents
        (tenant_id, client_id, shift_id, employee_id, incident_type, severity, description,
         reported_at, occurred_at, requires_review, source, source_compliance_record_id, source_channel,
         immediate_action_taken)
      values
        (new.tenant_id, new.client_id, new.shift_id, coalesce(new.employee_id, v_shift.employee_id),
         v_ch.incident_type,
         -- Neutral severity: the wizard records no severity, so this must be classified by a human.
         'medium',
         coalesce(nullif(btrim(v_ch.descr), ''),
                  format('%s incident flagged at shift completion (no description entered).', initcap(v_ch.channel))),
         coalesce(new.completed_at, now()),
         coalesce(v_shift.shift_date::timestamptz, new.completed_at, now()),
         true,
         'shift_completion', new.id, v_ch.channel,
         nullif(btrim(new.immediate_risks_notes), ''))
      returning id into v_new_id;
      v_created := v_created + 1;
    exception when others then
      -- Never fail a shift completion because the bridge could not write; alert instead.
      raise warning '[bridge_shift_compliance_incidents] record % channel %: %', new.id, v_ch.channel, sqlerrm;
    end;
  end loop;

  if v_created > 0 then
    perform public._notify_tenant_managers(new.tenant_id,
      'Incident reported at shift completion — needs classification',
      format('%s incident record(s) were created from a shift completion. They are recorded with a neutral severity and MUST be classified (type + severity) so any regulator deadline can be calculated.', v_created),
      'error', '/client-management');
  end if;

  return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.tg_care_plans_encrypt_pii()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_client_shift_no_overlap()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_other record;
begin
  -- Mirror the constraint's own predicate: cancelled and demo rows are out of scope.
  if new.status = 'cancelled' or coalesce(new.is_demo_data, false) then
    return new;
  end if;

  select cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.segment, e.full_name as worker
    into v_other
  from public.client_shifts cs
  left join public.employees e on e.id = cs.employee_id
  where cs.client_id = new.client_id
    and cs.id is distinct from new.id
    and cs.status <> 'cancelled'
    and coalesce(cs.is_demo_data, false) = false
    and public.shift_span(cs.shift_date, cs.start_time, cs.end_time)
        && public.shift_span(new.shift_date, new.start_time, new.end_time)
  limit 1;

  if v_other.id is not null then
    raise exception '%', format(
      'This client already has a shift at that time (%s %s to %s%s). A client can only have one shift, with one worker, at a time — whether NDIS or aged care. Move or cancel the existing shift first.',
      v_other.shift_date, v_other.start_time, v_other.end_time,
      coalesce(', assigned to ' || v_other.worker, ''))
      using errcode = 'exclusion_violation';
  end if;

  return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.tg_clients_encrypt_pii()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare k text;
begin
  if new.ndis_number is not null
     and (tg_op = 'INSERT' or new.ndis_number is distinct from old.ndis_number)
  then
    -- AU NDIS participant number: NINE digits starting 43 (myplace provider portal, bulk
    -- payment requests). The table CHECK can never see the plaintext (this trigger NULLs it),
    -- so this is the enforcement point. Strip spaces first — humans paste "43 123 4567".
    new.ndis_number := regexp_replace(new.ndis_number, '\s', '', 'g');
    if new.ndis_number !~ '^43\d{7}$' then
      raise exception 'Invalid NDIS participant number: must be 9 digits starting with 43'
        using errcode = '23514';
    end if;
    k := public._pii_key();
    new.ndis_number_enc  := pgp_sym_encrypt(new.ndis_number, k);
    new.ndis_number_mask := public._pii_mask(new.ndis_number);
    new.ndis_number      := null;   -- no cleartext at rest
  end if;

  if new.aged_care_number is not null
     and (tg_op = 'INSERT' or new.aged_care_number is distinct from old.aged_care_number)
  then
    if k is null then k := public._pii_key(); end if;
    new.aged_care_number_enc  := pgp_sym_encrypt(new.aged_care_number, k);
    new.aged_care_number_mask := public._pii_mask(new.aged_care_number);
    new.aged_care_number      := null;
  end if;

  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_encrypt_entity_bank()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.bank_account_number IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number AND NEW.bank_account_number IS NOT NULL)
  THEN
    NEW.bank_account_number_enc := pgp_sym_encrypt(NEW.bank_account_number, public._pii_key());
    NEW.bank_account_number := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END; $function$
;

CREATE OR REPLACE FUNCTION public.tg_job_listing_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare e record; ca record; v_requester uuid; v_title text; v_msg text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending_approval' then return new; end if;
    -- SC firms engaged with the participant
    for e in select distinct pe.entity_id from public.participant_engagements pe
              where pe.participant_id = new.participant_id and pe.service_kind = 'sc' and pe.status = 'active' loop
      perform public._notify_entity_members(e.entity_id, 'Job board approval needed',
        new.service_summary || ' — waiting for your approval before it is offered.', 'info', '/entity?s=job-board', false);
    end loop;
    -- in-house coordinators
    for ca in select distinct user_id from public.coordinator_assignments
               where client_id = new.participant_id and is_active and tenant_id = new.tenant_id loop
      perform public._notify_user(new.tenant_id, ca.user_id, 'Job board approval needed',
        new.service_summary || ' — waiting for your approval before it is offered.', 'info', '/job-board-approvals');
    end loop;
    return new;
  end if;

  if new.status is not distinct from old.status or new.status not in ('open', 'rejected', 'filled') then return new; end if;
  v_title := case new.status when 'open' then 'Listed on the job board' when 'rejected' then 'Job board request not approved' else 'Service placed' end;
  v_msg := new.service_summary || case new.status
             when 'open' then ' was approved and offered to subcontractors.'
             when 'rejected' then coalesce(' — ' || new.decision_notes, ' was not approved.')
             else ' has a provider — they will be in touch.' end;
  if new.raised_by is distinct from new.decided_by or new.status = 'filled' then
    perform public._notify_user(new.tenant_id, new.raised_by, v_title, v_msg,
      case new.status when 'rejected' then 'warning' else 'success' end, '/job-board-approvals');
  end if;
  if new.source_request_id is not null then
    select requested_by into v_requester from public.portal_requests where id = new.source_request_id;
    if v_requester is not null and v_requester is distinct from new.raised_by then
      perform public._notify_user(new.tenant_id, v_requester,
        case new.status when 'open' then 'Your request was approved' when 'rejected' then 'Your request was not approved' else 'A provider was found' end,
        case new.status when 'open' then new.service_summary || ' — we are finding a provider.'
                        when 'rejected' then new.service_summary || coalesce(' — ' || new.decision_notes, '')
                        else new.service_summary || ' — a provider has taken it on.' end,
        case new.status when 'rejected' then 'warning' else 'success' end, null);
    end if;
  end if;
  return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.tg_link_esigned_agreement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_path text; v_doc uuid;
BEGIN
  IF NEW.doc_type <> 'subcontractor_agreement' OR NEW.business_entity_id IS NULL THEN RETURN NEW; END IF;
  -- Fire once the envelope is completed (and refresh once the sealed copy exists).
  IF NEW.status <> 'completed' THEN RETURN NEW; END IF;
  IF OLD.status = 'completed' AND OLD.sealed_document_path IS NOT DISTINCT FROM NEW.sealed_document_path THEN RETURN NEW; END IF;

  v_path := COALESCE(NEW.sealed_document_path, NEW.source_document_path);
  SELECT id INTO v_doc FROM public.business_entity_documents
    WHERE entity_id = NEW.business_entity_id AND doc_type = 'subcontractor_agreement' LIMIT 1;
  IF v_doc IS NULL THEN
    INSERT INTO public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, storage_bucket, reference_no, issued_at, status, verified_at)
    VALUES (NEW.business_entity_id, NEW.tenant_id, 'subcontractor_agreement', v_path, 'files', 'E-signed via usign', current_date, 'verified', now());
  ELSE
    UPDATE public.business_entity_documents
      SET file_path = v_path, storage_bucket = 'files', reference_no = 'E-signed via usign', status = 'verified', verified_at = now(), uploaded_at = now()
      WHERE id = v_doc;
  END IF;
  PERFORM public.recompute_entity_onboarding(NEW.business_entity_id);
  RETURN NEW;
END; $function$
;

CREATE OR REPLACE FUNCTION public.tg_ndis_claims_encrypt_pii()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_notify_registration_declared()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  r public.tenant_registrations;
  v_platform uuid; v_tenant_name text; v_is_platform boolean; mgr record;
begin
  -- Only a *new or changed declaration* is an event. The daily revalidation cron rewrites
  -- verified_at / verification_method / register_match on the same row; ignoring updates where the
  -- declared facts are unchanged is what keeps this from firing every night.
  if tg_op = 'UPDATE'
     and NEW.status is not distinct from OLD.status
     and NEW.registration_number is not distinct from OLD.registration_number then
    return null;
  end if;

  -- Re-read the row rather than trusting NEW: trg_tenant_registration_autovalidate is AFTER and
  -- sorts earlier, so it may already have auto-verified this declaration via its own UPDATE, which
  -- NEW would not reflect. Without this re-read we would announce "awaiting review" for something
  -- that was verified microseconds ago.
  select * into r from public.tenant_registrations
   where tenant_id = NEW.tenant_id and program = NEW.program;
  if r.tenant_id is null then return null; end if;

  -- Nothing to review unless they claim to be registered and are not yet verified.
  if r.status <> 'registered' or r.verified_at is not null then
    return null;
  end if;

  select is_platform, name into v_is_platform, v_tenant_name from public.tenants where id = r.tenant_id;
  if coalesce(v_is_platform, false) then return null; end if;  -- PRTCAS self-verifies

  -- Provider side: confirm receipt and set the expectation, so "registered" not working is never a
  -- silent mystery.
  for mgr in
    select distinct ur.user_id from public.user_roles ur
      join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = r.tenant_id and ur.role = 'company_admin'::app_role
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (r.tenant_id, mgr.user_id,
      upper(r.program) || ' registration submitted for verification',
      'We received your ' || upper(r.program) || ' registration number and are verifying it against the '
      || 'official register. Until it is verified you keep operating under the Protector & Care umbrella '
      || 'and cannot claim directly.',
      'info', false, '/admin');
  end loop;

  -- Platform side: this is the handoff that was missing entirely.
  select id into v_platform from public.tenants where is_platform is true order by created_at limit 1;
  if v_platform is not null then
    for mgr in
      select distinct ur.user_id from public.user_roles ur
        join public.profiles pr on pr.id = ur.user_id
       where pr.tenant_id = v_platform and ur.role = 'platform_admin'::app_role
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (v_platform, mgr.user_id,
        'Provider registration awaiting verification',
        coalesce(v_tenant_name, 'A tenant') || ' declared ' || upper(r.program) || ' registration '
        || coalesce(r.registration_number, '(no number)')
        || case when r.verification_method = 'register_review'
                then ' — the official register did not match it.'
                when coalesce((r.register_match->>'register_loaded')::boolean, false) then '.'
                else ' — the official register is not loaded, so it could not be auto-checked.' end,
        'warning', false, '/admin');
    end loop;
  end if;

  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_ops_exception_apply_action()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_mode text := coalesce(current_setting('app.ops_resolution', true), '');
  wt public.worker_timesheets;
  ca public.clinical_appointments;
  v_rostered numeric;
  v_emp record;
  v_tz text;
  v_start timestamptz; v_end timestamptz;
  v_shift uuid;
begin
  if not (old.status = 'open' and new.status = 'resolved' and v_mode in ('single','group')) then
    return new;
  end if;

  -- ---- timesheet_delta: approve / trim / reject act on the timesheet -----
  if new.type = 'timesheet_delta' and new.source_table = 'worker_timesheets'
     and new.resolution_action in ('approve','trim','reject') then
    select * into wt from public.worker_timesheets
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    -- A stale card (timesheet re-opened, deleted, or already reviewed) may
    -- still be resolved as cleanup — but never mutates anything.
    if wt.id is not null and wt.status = 'submitted' then
      if new.resolution_action = 'approve' then
        update public.worker_timesheets
           set status = 'approved', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Approved from the Ops Inbox — submitted hours accepted despite roster variance',
               updated_at = now()
         where id = wt.id;
      elsif new.resolution_action = 'trim' then
        select coalesce(sum(
          case when cs.end_time >= cs.start_time
               then extract(epoch from (cs.end_time - cs.start_time))/3600.0
               else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end
        ),0) into v_rostered
          from public.client_shifts cs
         where cs.tenant_id = wt.tenant_id and cs.employee_id = wt.employee_id
           and cs.status = 'completed'
           and cs.shift_date >= wt.week_start and cs.shift_date < wt.week_start + 7;
        if v_rostered <= 0 then
          raise exception 'cannot trim to the roster — no completed rostered hours found for the week of %', wt.week_start;
        end if;
        update public.worker_timesheets
           set total_hours = round(v_rostered, 2), status = 'approved',
               reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = format('Trimmed from %sh to the rostered %sh and approved from the Ops Inbox',
                                    round(coalesce(wt.total_hours,0),2), round(v_rostered,2)),
               updated_at = now()
         where id = wt.id;
      else -- reject
        update public.worker_timesheets
           set status = 'rejected', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Rejected from the Ops Inbox — the hours don''t match the roster; please correct and resubmit',
               updated_at = now()
         where id = wt.id;
        -- Tell the worker, if they have a portal account.
        insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        select wt.tenant_id, e.user_id, 'Timesheet returned',
               'Your timesheet for the week of '||to_char(wt.week_start,'DD Mon')||' was returned: the hours don''t match the roster. Please correct and resubmit.',
               'timesheet', false, '/worker'
          from public.employees e
         where e.id = wt.employee_id and e.user_id is not null;
      end if;
      -- Approval locks that week's attendance, exactly like auto-approval.
      if new.resolution_action in ('approve','trim') then
        update public.client_attendance
           set is_locked = true, locked_at = now()
         where tenant_id = wt.tenant_id and employee_id = wt.employee_id
           and check_in >= wt.week_start::timestamptz
           and check_in < (wt.week_start + 7)::timestamptz
           and is_locked = false;
      end if;
    end if;
  end if;

  -- ---- handoff_expiring: mark_booked really confirms the appointment ------
  if new.type = 'handoff_expiring' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'mark_booked' then
    select * into ca from public.clinical_appointments
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    if ca.id is null or ca.state in ('cancelled_by_clinic','completed') then
      raise exception 'this booking can no longer be confirmed (state: %) — dismiss the card instead',
        coalesce(ca.state, 'deleted');
    end if;
    if ca.state in ('handed_off','expired') then
      -- The UI''s confirm path creates the escort shift; confirming from the
      -- inbox must too, or an escorted appointment confirms with no worker.
      if ca.escort_requested and ca.escort_shift_id is null then
        v_tz := public.tenant_tz(ca.tenant_id);
        v_start := ca.appointment_start - make_interval(mins => ca.travel_lead_minutes);
        v_end   := ca.appointment_end + make_interval(mins => ca.return_travel_minutes);
        insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment, notes)
        values (ca.tenant_id, ca.client_id,
                (v_start at time zone v_tz)::date,
                (v_start at time zone v_tz)::time,
                (v_end at time zone v_tz)::time,
                'scheduled', 'ndis',
                format('ESCORT: %s%s. Appointment %s–%s inside the shift window (travel %s+%s min).',
                       ca.clinic_name, coalesce(' ('||ca.practitioner||')',''),
                       to_char(ca.appointment_start at time zone v_tz, 'HH24:MI'),
                       to_char(ca.appointment_end at time zone v_tz, 'HH24:MI'),
                       ca.travel_lead_minutes, ca.return_travel_minutes))
        returning id into v_shift;
      end if;
      update public.clinical_appointments
         set state = 'confirmed', confirmation_source = 'manual',
             escort_shift_id = coalesce(v_shift, escort_shift_id)
       where id = ca.id;
    end if; -- already confirmed → resolving the stale card is fine, no-op
  end if;

  -- ---- unfunded_booking: confirm_private records the answer ---------------
  if new.type = 'unfunded_booking' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'confirm_private' then
    update public.clinical_appointments
       set privately_funded = true, updated_at = now()
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
  end if;

  -- ---- screening_block: notify_worker really notifies ---------------------
  if new.type = 'screening_block' and new.source_table = 'screening_records'
     and new.resolution_action = 'notify_worker' then
    select e.id, e.user_id, e.email, e.full_name, sr.expiry_date into v_emp
      from public.screening_records sr
      join public.employees e on e.id = sr.employee_id
     where sr.id = new.source_id::uuid and sr.tenant_id = new.tenant_id;
    if v_emp.id is null then
      null; -- record gone: stale-card cleanup
    elsif v_emp.user_id is null then
      raise exception '% has no portal account — contact them directly%',
        coalesce(v_emp.full_name, 'This worker'),
        coalesce(' (email on file: '||v_emp.email||')', '');
    else
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (new.tenant_id, v_emp.user_id, 'Screening clearance renewal',
              'Your worker screening clearance '||
              coalesce('expires '||to_char(v_emp.expiry_date,'DD Mon YYYY'), 'needs attention')||
              '. Please start the renewal now — an expired clearance blocks rostering.',
              'compliance', false, '/worker');
    end if;
  end if;

  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_privacy_complaint_clocks()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_ack int; v_resp int;
begin
  if tg_op = 'INSERT' then
    select coalesce(complaint_acknowledge_days, 7), coalesce(complaint_response_days, 30)
      into v_ack, v_resp from public.privacy_config where tenant_id = new.tenant_id;
    v_ack := coalesce(v_ack, 7);
    v_resp := coalesce(v_resp, 30);

    new.acknowledge_due_at := coalesce(new.acknowledge_due_at,
                                       new.received_at + make_interval(days => v_ack));
    new.response_due_at := coalesce(new.response_due_at,
                                    new.received_at + make_interval(days => v_resp));
    new.reference := coalesce(new.reference,
      'PC-' || to_char(new.received_at, 'YYYYMM') || '-' || upper(substr(replace(new.id::text,'-',''), 1, 6)));
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_proda_claim_queue_encrypt_pii()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.tg_remittance_hold_and_timing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  -- The two-strike hold, applied wherever the remittance came from. review_subcontractor_claim
  -- hard-codes 'pending' and never asks; asking here means it cannot forget.
  if tg_op = 'INSERT' and new.provider_id is not null then
    if public.contractor_on_hold(new.provider_id) then
      new.status := 'held';
      new.held_reason := coalesce(new.held_reason,
        'Two or more unresolved compliance faults in the last 90 days.');
    end if;
  end if;

  -- Payability follows the funder's money, not our invoice.
  if new.funder_paid_at is not null and new.payable_after is null then
    new.payable_after := (new.funder_paid_at
      + make_interval(days => coalesce(
          (select remittance_days_after_funder_payment from public.claim_gate_config
            where tenant_id = new.tenant_id), 7)))::date;
  end if;

  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_roc_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_status text;
begin
  if tg_table_name = 'sil_roc_versions' then
    if tg_op = 'DELETE' then
      if old.status <> 'draft' and auth.uid() is not null then
        raise exception 'an activated RoC version is claiming history — it is never deleted' using errcode = '42501';
      end if;
      return old;
    end if;
    if old.status <> 'draft'
       and coalesce(current_setting('app.roc_activation', true), '') <> 'on' then
      raise exception 'RoC version % is % — corrections are a NEW version', old.version_no, old.status
        using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  else
    -- blocks: writable only while their version is draft
    select status into v_status from public.sil_roc_versions
     where id = coalesce(new.roc_version_id, old.roc_version_id);
    if v_status is distinct from 'draft' then
      raise exception 'the RoC version is % — blocks are frozen; corrections are a NEW version', v_status
        using errcode = '42501';
    end if;
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
end $function$
;

CREATE OR REPLACE FUNCTION public.tg_subscriptions_guard_billing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  -- Only API callers are restricted. Edge functions run as service_role; cron, migrations and the
  -- owner connection have no role set ('none'). Platform staff may correct billing by hand.
  v_role text := coalesce(nullif(current_setting('role', true), ''), 'none');
  v_priv boolean := v_role not in ('authenticated', 'anon') or public.has_role(auth.uid(), 'platform_admin');
begin
  if tg_op = 'DELETE' then
    if old.is_platform_billing and not v_priv then
      raise exception 'billing_row_forbidden' using errcode = '42501';
    end if;
    return old;
  end if;

  -- A row carrying billing state IS the billing row, whoever writes it.
  if new.plan_code is not null or new.stripe_subscription_id is not null or new.stripe_customer_id is not null
     or new.trial_ends_at is not null or new.seats is not null or new.pending_plan_code is not null then
    new.is_platform_billing := true;
  end if;

  if v_priv then return new; end if;

  if tg_op = 'INSERT' then
    if new.is_platform_billing then
      raise exception 'billing_row_forbidden' using errcode = '42501';
    end if;
  elsif old.is_platform_billing or new.is_platform_billing then
    raise exception 'billing_row_forbidden' using errcode = '42501';
  end if;
  return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.tg_tenants_guard_billing_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_role text := current_setting('role', true);
begin
  if NEW.plan is not distinct from OLD.plan
     and NEW.max_modules is not distinct from OLD.max_modules
     and NEW.trial_ends_at is not distinct from OLD.trial_ends_at
     and NEW.trial_expired_at is not distinct from OLD.trial_expired_at then
    return NEW;
  end if;

  if v_role is null or v_role in ('none', 'postgres', 'supabase_admin', 'service_role') then
    return NEW;
  end if;

  if public.has_role(auth.uid(), 'platform_admin') then
    return NEW;
  end if;

  raise exception
    'plan_change_forbidden: subscription plan, module cap and trial clock are set by the billing system, not by the client'
    using errcode = '42501';
end;
$function$
;

CREATE OR REPLACE FUNCTION public.unattributed_upload_scans()
 RETURNS TABLE(bucket text, path text, scan_status text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select s.bucket, s.path, s.scan_status::text, s.created_at
    from public.upload_scans s where s.tenant_id is null order by s.created_at desc;
$function$
;

CREATE OR REPLACE FUNCTION public.update_my_entity_contact(_entity_id uuid, _trading_name text DEFAULT NULL::text, _contact_email text DEFAULT NULL::text, _registered_address text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_old public.business_entities;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.entity_id = _entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin')
  ) THEN
    RAISE EXCEPTION 'not authorised for this entity' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_old FROM public.business_entities WHERE id = _entity_id;
  IF v_old.id IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;

  IF _contact_email IS NOT NULL AND btrim(_contact_email) <> ''
     AND position('@' in _contact_email) = 0 THEN
    RAISE EXCEPTION 'contact_email must be a valid email address';
  END IF;

  UPDATE public.business_entities
  SET trading_name       = CASE WHEN _trading_name IS NULL THEN trading_name ELSE NULLIF(btrim(_trading_name),'') END,
      contact_email      = CASE WHEN _contact_email IS NULL THEN contact_email ELSE NULLIF(btrim(_contact_email),'') END,
      registered_address = CASE WHEN _registered_address IS NULL THEN registered_address ELSE NULLIF(btrim(_registered_address),'') END,
      updated_at         = now()
  WHERE id = _entity_id;

  -- Business-detail changes are audit-relevant: they alter who PRTCAS corresponds with.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, old_data, new_data)
  VALUES (v_old.tenant_id, v_uid, 'entity_contact_updated', 'business_entities',
          jsonb_build_object('trading_name', v_old.trading_name, 'contact_email', v_old.contact_email,
                             'registered_address', v_old.registered_address),
          jsonb_build_object('entity_id', _entity_id,
                             'trading_name', COALESCE(_trading_name, v_old.trading_name),
                             'contact_email', COALESCE(_contact_email, v_old.contact_email),
                             'registered_address', COALESCE(_registered_address, v_old.registered_address)));
END;
$function$
;

CREATE OR REPLACE FUNCTION public.upload_read_allowed(_bucket text, _name text, _created timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case
    when not exists (select 1 from public.upload_scan_policy p
                      where p.bucket = _bucket and p.mode = 'enforce') then true
    when _created < (select enforce_from from public.upload_scan_policy where bucket = _bucket) then true
    else exists (select 1 from public.upload_scans s
                  where s.bucket = _bucket and s.path = _name and s.scan_status = 'clean')
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.upsert_client_allergy(_client_id uuid, _allergen text, _reaction text DEFAULT NULL::text, _severity text DEFAULT 'unknown'::text, _source text DEFAULT 'manual'::text, _source_document_id uuid DEFAULT NULL::uuid, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid; v_existing record; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_allergen),'') = '' then
    raise exception 'an allergy needs an allergen' using errcode='22023';
  end if;

  select * into v_existing from public.client_allergies
   where client_id = _client_id and lower(allergen) = lower(btrim(_allergen)) and ended_at is null;

  if v_existing.id is null then
    insert into public.client_allergies (tenant_id, client_id, allergen, reaction, severity,
                                         notes, source, source_document_id, recorded_by)
    values (v_tenant, _client_id, btrim(_allergen), _reaction, coalesce(_severity,'unknown'),
            _notes, _source, _source_document_id, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  -- Same allergen already known. A weaker source may not downgrade or contradict a stronger one.
  if public.clinical_source_rank(_source) < public.clinical_source_rank(v_existing.source)
     and (coalesce(_severity,'unknown') is distinct from v_existing.severity
          or coalesce(_reaction,'') is distinct from coalesce(v_existing.reaction,'')) then
    insert into public.client_clinical_conflicts (
      tenant_id, client_id, field_path, held_value, held_source,
      proposed_value, proposed_source, proposed_document_id)
    values (v_tenant, _client_id, 'allergy:' || lower(btrim(_allergen)),
            v_existing.severity || coalesce(' / ' || v_existing.reaction, ''), v_existing.source,
            coalesce(_severity,'unknown') || coalesce(' / ' || _reaction, ''), _source, _source_document_id);
    return v_existing.id;
  end if;

  update public.client_allergies
     set reaction = coalesce(_reaction, reaction),
         severity = case when _severity is null or _severity = 'unknown' then severity else _severity end,
         notes = coalesce(_notes, notes),
         source = _source,
         source_document_id = coalesce(_source_document_id, source_document_id)
   where id = v_existing.id;
  return v_existing.id;
end $function$
;

CREATE OR REPLACE FUNCTION public.validate_provider_registration(_tenant_id uuid, _program text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  r public.tenant_registrations; m jsonb;
  v_loaded boolean; v_found boolean; v_status text; v_valid boolean; v_is_platform boolean;
  v_platform uuid; v_new_verified timestamptz; v_new_method text; v_new_umbrella uuid;
  v_outcome text; mgr record; v_tenant_name text;
BEGIN
  SELECT * INTO r FROM public.tenant_registrations WHERE tenant_id=_tenant_id AND program=_program;
  IF r.tenant_id IS NULL THEN RETURN 'no_declaration'; END IF;
  IF r.status <> 'registered' OR r.registration_number IS NULL OR btrim(r.registration_number)='' THEN
    RETURN 'not_applicable';
  END IF;

  m := public._register_match(_program, r.registration_number);
  v_loaded := COALESCE((m->>'register_loaded')::boolean, false);
  v_found  := COALESCE((m->>'found')::boolean, false);
  v_status := m->>'status';
  SELECT is_platform INTO v_is_platform FROM public.tenants WHERE id=_tenant_id;

  -- Register not loaded yet → can't validate; snapshot the (empty) match and come back later.
  IF NOT v_loaded THEN
    UPDATE public.tenant_registrations SET register_match=m, updated_at=now()
      WHERE tenant_id=_tenant_id AND program=_program;
    RETURN 'register_not_loaded';
  END IF;

  -- The platform owner (PRTCAS) is never auto-downgraded.
  v_valid := (v_found AND v_status = 'registered') OR COALESCE(v_is_platform, false);
  SELECT id INTO v_platform FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;

  IF v_valid THEN
    v_new_verified := COALESCE(r.verified_at, now());
    v_new_method   := CASE WHEN r.verification_method='manual' THEN 'manual' ELSE 'register_auto' END;
    v_new_umbrella := NULL;
    v_outcome := 'verified';
  ELSIF r.verification_method = 'manual' THEN
    -- A human explicitly approved; respect it, just record the register disagreement.
    v_new_verified := r.verified_at; v_new_method := 'manual'; v_new_umbrella := r.umbrella_tenant_id;
    v_outcome := 'manual_override_flagged';
  ELSE
    -- Register loaded and the declaration is not an active match → cannot claim directly.
    v_new_verified := NULL; v_new_method := 'register_review'; v_new_umbrella := v_platform;
    v_outcome := 'downgraded';
  END IF;

  IF r.verified_at IS DISTINCT FROM v_new_verified
     OR r.verification_method IS DISTINCT FROM v_new_method
     OR r.umbrella_tenant_id IS DISTINCT FROM v_new_umbrella
     OR r.register_match IS DISTINCT FROM m THEN
    UPDATE public.tenant_registrations
       SET verified_at=v_new_verified, verification_method=v_new_method,
           umbrella_tenant_id=v_new_umbrella, register_match=m, updated_at=now()
     WHERE tenant_id=_tenant_id AND program=_program;
  END IF;

  -- Notify only on a real verified↔unverified transition (keeps the daily cron quiet).
  IF (r.verified_at IS NULL) <> (v_new_verified IS NULL) THEN
    SELECT name INTO v_tenant_name FROM public.tenants WHERE id=_tenant_id;
    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=_tenant_id AND ur.role IN ('company_admin'::app_role,'platform_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (_tenant_id, mgr.user_id,
        CASE WHEN v_new_verified IS NOT NULL THEN upper(_program)||' registration verified'
             ELSE upper(_program)||' registration needs review' END,
        CASE WHEN v_new_verified IS NOT NULL
             THEN 'Your '||upper(_program)||' provider registration was automatically verified against the official register.'
             ELSE 'Your declared '||upper(_program)||' registration could not be matched to an active entry on the official register, so it can''t claim directly until resolved.' END,
        CASE WHEN v_new_verified IS NOT NULL THEN 'success' ELSE 'warning' END,
        false, '/settings');
    END LOOP;
    IF v_new_verified IS NULL AND v_platform IS NOT NULL THEN
      FOR mgr IN
        SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
        WHERE pr.tenant_id=v_platform AND ur.role='platform_admin'::app_role
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (v_platform, mgr.user_id, 'Provider registration failed auto-check',
          COALESCE(v_tenant_name,'A tenant')||' declared '||upper(_program)||' registered but was not matched on the official register.',
          'warning', false, '/admin/ndis-providers');
      END LOOP;
    END IF;
  END IF;

  RETURN v_outcome;
END; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_add_expense__pre_br1(_session_token text, _category text, _amount numeric, _note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_id uuid; v_cat text; v_label text; v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  -- The design's three categories.
  select c, l into v_cat, v_label from (values ('client_activity', 'participant_activity', 'Client activity'),
                                                ('consumables', 'supplies', 'Consumables'),
                                                ('parking', 'travel', 'Parking')) m(k, c, l)
   where m.k = _category;
  if v_cat is null then raise exception 'invalid_category'; end if;
  if _amount is null or _amount <= 0 or _amount > 5000 then raise exception 'invalid_amount'; end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  insert into public.expenses (tenant_id, employee_id, description, amount, category, status, expense_date, created_by, notes)
  values (_session.tenant_id, _session.employee_id,
          v_label || coalesce(' — ' || nullif(btrim(_note), ''), ''), round(_amount, 2), v_cat::public.expense_category,
          'submitted', (now() at time zone public.tenant_tz(_session.tenant_id))::date, v_uid, 'Submitted from the worker app')
  returning id into v_id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Expense claim',
    (select full_name from public.employees where id = _session.employee_id) || ' claimed $' || to_char(round(_amount, 2), 'FM999990.00') || ' (' || v_label || ').',
    'info', '/expenses');
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_add_manual_timesheet__pre_br1(_session_token text, _work_date date, _start time without time zone, _end time without time zone, _note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_hours numeric; v_shift record; v_id uuid; v_name text; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  if _work_date is null or _start is null or _end is null then raise exception 'invalid_times'; end if;
  if _work_date > v_today or _work_date < v_today - 28 then raise exception 'manual_entry_window'; end if;
  v_hours := round((extract(epoch from (_end - _start)) / 3600.0)::numeric + case when _end <= _start then 24 else 0 end, 2);
  if v_hours <= 0 or v_hours > 16 then raise exception 'invalid_times'; end if;
  if exists (select 1 from public.timesheet_manual_entries m where m.employee_id = _session.employee_id and m.work_date = _work_date
              and m.status <> 'declined' and m.start_time < _end and m.end_time > _start) then
    raise exception 'overlapping_entry';
  end if;
  -- Link it to that day's rostered shift when the times fall in its check-in window (2 h either
  -- side); otherwise the manager picks the client when approving.
  select s.id, s.client_id into v_shift from public.client_shifts s
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id and s.shift_date = _work_date
     and coalesce(s.status, '') <> 'cancelled'
     and _start between s.start_time - interval '2 hours' and s.end_time + interval '2 hours'
   order by abs(extract(epoch from (s.start_time - _start)))
   limit 1;
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, shift_id, client_id, note)
  values (_session.tenant_id, _session.employee_id, _work_date, _start, _end, v_hours, v_shift.id, v_shift.client_id, nullif(btrim(_note), ''))
  returning id into v_id;
  select full_name into v_name from public.employees where id = _session.employee_id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Timesheet correction',
    coalesce(v_name, 'A worker') || ' added a manual entry for ' || to_char(_work_date, 'Dy DD Mon') || ' (' ||
    to_char(_start, 'HH24:MI') || '–' || to_char(_end, 'HH24:MI') || ').', 'info', '/timesheet-approvals');
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_check_in(_session_token text, _shift_id uuid, _lat double precision DEFAULT NULL::double precision, _lng double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; _shift record; _att_id uuid; _gap text; _c record; _dist double precision; _radius integer;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select id, client_id, tenant_id, employee_id, shift_date, status into _shift
  from public.client_shifts
  where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;
  if _shift.status in ('cancelled', 'completed') then raise exception 'shift_closed'; end if;

  -- Idempotent: reuse an already-open attendance for this shift.
  select id into _att_id from public.client_attendance
   where shift_id = _shift_id and employee_id = _session.employee_id and check_out is null
   order by check_in desc limit 1;
  if _att_id is not null then return jsonb_build_object('ok', true, 'attendance_id', _att_id); end if;

  _gap := public.worker_compliance_gap(_session.employee_id, current_date);
  if _gap is not null then raise exception 'compliance_blocked:%', _gap; end if;

  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
    from public.clients where id = _shift.client_id;
  if _c.latitude is not null and _c.longitude is not null then
    if _lat is null or _lng is null then raise exception 'location_required'; end if;
    _dist := 6371000 * 2 * asin(sqrt(
               power(sin(radians(_lat - _c.latitude) / 2), 2)
               + cos(radians(_c.latitude)) * cos(radians(_lat)) * power(sin(radians(_lng - _c.longitude) / 2), 2)));
    _radius := _c.radius;
    if _dist > _radius then
      insert into public.geofence_violations (tenant_id, shift_id, employee_id, client_id, worker_lat, worker_lng,
                                              client_lat, client_lng, distance_meters, allowed_radius_meters, action_taken)
      values (_shift.tenant_id, _shift_id, _session.employee_id, _shift.client_id, _lat, _lng,
              _c.latitude, _c.longitude, round(_dist::numeric), _radius, 'blocked');
      begin
        perform public._raise_shift_alert(_shift.tenant_id, _shift_id, _shift.client_id, _session.employee_id,
          'geofence_violation', 'high', 'Geofence Violation — Check-in Blocked',
          format('Worker attempted check-in %sm from client (allowed: %sm) from the mobile app.', round(_dist::numeric), _radius));
      exception when others then null;
      end;
      return jsonb_build_object('ok', false, 'reason', 'outside_geofence', 'distance', round(_dist::numeric), 'radius', _radius);
    end if;
  end if;

  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id, _shift_id, now(), _lat, _lng)
  returning id into _att_id;

  update public.client_shifts set status = 'in_progress', updated_at = now() where id = _shift_id;
  return jsonb_build_object('ok', true, 'attendance_id', _att_id);
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_clock_out(_session_token text, _shift_id uuid, _lat double precision DEFAULT NULL::double precision, _lng double precision DEFAULT NULL::double precision, _notes text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare _session record; _att record; _hours numeric;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select * into _att from public.client_attendance
   where shift_id = _shift_id and employee_id = _session.employee_id and check_out is null
     and tenant_id = _session.tenant_id
   order by check_in desc limit 1;
  if _att.id is null then raise exception 'No open attendance to clock out'; end if;

  _hours := round((extract(epoch from (now() - _att.check_in)) / 3600.0)::numeric, 2);

  update public.client_attendance
     set check_out = now(), check_out_lat = _lat, check_out_lng = _lng,
         worked_hours = _hours, notes = coalesce(nullif(trim(_notes), ''), notes)
   where id = _att.id;

  update public.client_shifts
     set status = 'completed', completed_at = now(),
         notes = case when _notes is not null and length(trim(_notes)) > 0
                      then coalesce(notes || e'\n', '') || 'Service note: ' || trim(_notes)
                      else notes end,
         updated_at = now()
   where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;

  -- Bill it through the same chain the wizard uses (audit fix #1). Never blocks the clock-out.
  begin
    perform public.bill_completed_shift(_shift_id, null);
  exception when others then
    begin
      perform public._raise_shift_alert(
        _session.tenant_id, _shift_id,
        (select client_id from public.client_shifts where id = _shift_id),
        _session.employee_id,
        'billing_failed', 'high',
        'Mobile clock-out succeeded but billing failed',
        sqlerrm);
    exception when others then null;
    end;
  end;

  return _hours;
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_complete_shift(_session_token text, _shift_id uuid, _lat double precision, _lng double precision, _note text, _wellbeing jsonb DEFAULT '{}'::jsonb, _km numeric DEFAULT NULL::numeric, _declared boolean DEFAULT false, _incident jsonb DEFAULT NULL::jsonb, _supports jsonb DEFAULT NULL::jsonb, _missed_reason text DEFAULT NULL::text, _medication text DEFAULT NULL::text, _transported boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; _shift record; v_hours numeric; v_wb text; v_note_id uuid; v_inc_id uuid; v_sev text; v_program text; v_rate numeric;
        v_done int := 0; v_total int := 0; v_missed text; v_extra text; v_coords int := 0; r record; v_first_coord text; v_level int;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not coalesce(_declared, false) then raise exception 'declaration_required'; end if;
  if length(btrim(coalesce(_note, ''))) < 20 then raise exception 'note_too_short'; end if;
  if _km is not null and (_km < 0 or _km > 1000) then raise exception 'invalid_km'; end if;
  if _incident is not null and length(btrim(coalesce(_incident->>'description', ''))) < 20 then raise exception 'incident_description_too_short'; end if;
  if _supports is not null and jsonb_typeof(_supports) <> 'array' then raise exception 'invalid_supports'; end if;

  if _supports is not null then
    select count(*), count(*) filter (where coalesce((x->>'done')::boolean, false)),
           string_agg(x->>'label', ', ') filter (where not coalesce((x->>'done')::boolean, false))
      into v_total, v_done, v_missed
      from jsonb_array_elements(_supports) x;
    if v_done < v_total and length(btrim(coalesce(_missed_reason, ''))) = 0 then raise exception 'missed_reason_required'; end if;
  end if;

  select s.id, s.client_id, s.tenant_id, s.shift_date, s.schads_level, c.segment, c.name as client_name into _shift
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.id = _shift_id and s.tenant_id = _session.tenant_id and s.employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;

  v_hours := public.worker_mobile_clock_out(_session_token, _shift_id, _lat, _lng, _note);

  v_rate := public.ato_km_rate(_shift.shift_date);
  if _km is not null then
    update public.client_shifts set mileage_km = _km, updated_at = now() where id = _shift_id;
    if _km > 0 then
      insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount, idempotency_key)
      values (_shift.tenant_id, _session.employee_id, _shift_id, _shift.client_id, _km, v_rate, round(_km * v_rate, 2), 'km_' || _shift_id::text)
      on conflict (idempotency_key) do nothing;
    end if;
  end if;
  if _transported is not null then
    update public.client_shifts set allowances_json = coalesce(allowances_json, '{}'::jsonb) || jsonb_build_object('client_transported', _transported)
     where id = _shift_id;
  end if;

  v_wb := nullif(concat_ws(' · ',
            case when _wellbeing ? 'mood' then 'mood ' || (_wellbeing->>'mood') end,
            case when _wellbeing ? 'meals' then 'meals ' || (_wellbeing->>'meals') end,
            case when _wellbeing ? 'mobility' then 'mobility ' || (_wellbeing->>'mobility') end), '');
  v_extra := nullif(concat_ws(e'\n',
            case when v_total > 0 then 'Supports: ' || v_done || ' of ' || v_total || ' delivered'
                 || coalesce('. Not delivered: ' || v_missed || ' — ' || btrim(_missed_reason), '') || '.' end,
            case when nullif(btrim(_medication), '') is not null then 'Medication: ' || btrim(_medication) || '.' end,
            case when _transported then 'Client transported.' end), '');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id::text, 'progress',
          btrim(_note) || coalesce(e'\n\nWellbeing: ' || v_wb, '') || coalesce(e'\n' || v_extra, ''), _shift_id)
  returning id into v_note_id;

  if _incident is not null then
    v_sev := case lower(coalesce(_incident->>'severity', 'minor'))
               when 'reportable' then 'critical' when 'moderate' then 'medium' else 'low' end;
    v_program := case _shift.segment when 'aged_care' then 'aged_care' when 'childcare' then 'childcare' else 'ndis' end;
    insert into public.incidents (tenant_id, client_id, shift_id, employee_id, incident_type, severity, description,
                                  status, reported_at, occurred_at, became_aware_at, program, triage_status, source)
    values (_shift.tenant_id, _shift.client_id, _shift_id, _session.employee_id,
            coalesce(nullif(_incident->>'type', ''), 'other'), v_sev, btrim(_incident->>'description'),
            'open', now(), coalesce((_incident->>'occurred_at')::timestamptz, now()), now(), v_program, 'needs_triage', 'worker_mobile')
    returning id into v_inc_id;
  end if;

  -- Tell the client's coordinator(s) the shift is done (and anything not delivered).
  for r in
    select ca.user_id, p.full_name from public.coordinator_assignments ca left join public.profiles p on p.id = ca.user_id
     where ca.client_id = _shift.client_id and ca.is_active and ca.tenant_id = _shift.tenant_id
  loop
    perform public._notify_user(_shift.tenant_id, r.user_id,
      'Shift completed — ' || coalesce(_shift.client_name, 'client'),
      coalesce(v_done || ' of ' || nullif(v_total, 0) || ' supports delivered', 'Progress note filed')
        || case when v_done < v_total then ' · reason: ' || btrim(_missed_reason) else '' end
        || case when v_inc_id is not null then ' · incident reported' else '' end,
      case when v_inc_id is not null or v_done < v_total then 'warning' else 'info' end,
      '/client-management?tab=notes');
    v_coords := v_coords + 1;
    v_first_coord := coalesce(v_first_coord, r.full_name);
  end loop;

  v_level := coalesce(_shift.schads_level, (select schads_level from public.employees where id = _session.employee_id));
  return jsonb_build_object('hours', v_hours, 'note_id', v_note_id, 'incident_id', v_inc_id,
    'ref', public._shift_ref(_shift_id), 'schads_level', v_level,
    'km', _km, 'km_amount', case when _km > 0 then round(_km * v_rate, 2) end,
    'supports_done', v_done, 'supports_total', v_total,
    'coordinator', v_first_coord, 'coordinators_notified', v_coords);
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_alerts(_session_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_docs jsonb; v_cancel jsonb; v_gap text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_gap := public.worker_compliance_gap(_session.employee_id, current_date);
  select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'expiry_date', d.expiry_date,
                                               'days', d.expiry_date - current_date) order by d.expiry_date), '[]'::jsonb)
    into v_docs
    from (select coalesce(nullif(replace(q.qualification_type::text, '_', ' '), ''), 'Document') as name, q.expiry_date
            from public.employee_qualifications q
           where q.employee_id = _session.employee_id and q.expiry_date is not null
             and q.deleted_at is null and q.expiry_date <= current_date + 30) d;
  -- Cancellation pay owed to this worker (SCHADS short-notice cancellation), newest first.
  select coalesce(jsonb_agg(jsonb_build_object('shift_date', p.shift_date, 'client', c.name, 'hours', p.hours,
                                               'amount_estimate', p.amount_estimate, 'status', p.status) order by p.shift_date desc), '[]'::jsonb)
    into v_cancel
    from public.cancellation_pay_items p
    left join public.client_shifts s on s.id = p.shift_id
    left join public.clients c on c.id = s.client_id
   where p.employee_id = _session.employee_id and p.tenant_id = _session.tenant_id
     and p.shift_date >= current_date - 30
     and coalesce(p.status, '') not in ('superseded', 'void', 'cancelled');
  return jsonb_build_object('compliance_gap', v_gap, 'documents', v_docs, 'cancellations', v_cancel);
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_shift(_session_token text, _shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; s record; c record; v_plan uuid; v_tasks jsonb; v_meds jsonb; v_coord text; v_att record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select * into s from public.client_shifts
   where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;
  if s.id is null then raise exception 'Shift not found for this worker'; end if;
  select * into c from public.clients where id = s.client_id;

  -- Rostered supports: the shift's care plan, else the client's current active plan.
  v_plan := coalesce(s.care_plan_id, (
    select cp.id from public.care_plans cp
     where cp.client_id = s.client_id and coalesce(cp.review_status, 'active') = 'active' and coalesce(cp.status, 'active') = 'active'
       and (cp.plan_end_date is null or cp.plan_end_date >= s.shift_date)
     order by cp.plan_start_date desc nulls last limit 1));
  select coalesce(jsonb_agg(label order by ord), '[]'::jsonb) into v_tasks from (
    select distinct on (lower(label)) label, ord from (
      select coalesce(nullif(btrim(sp.description), ''), sp.support_category) as label, sp.created_at as ord
        from public.care_plan_supports sp
       where sp.care_plan_id = v_plan and coalesce(sp.review_status, 'active') = 'active'
    ) x where label is not null order by lower(label), ord
  ) t;
  if jsonb_array_length(v_tasks) = 0 and coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) is not null then
    v_tasks := jsonb_build_array(coalesce(nullif(btrim(s.service_type), ''), btrim(s.title)));
  end if;

  select coalesce(jsonb_agg(concat_ws(' ', m.medication_name, nullif(btrim(m.dosage), '')) || coalesce(' (' || nullif(btrim(m.frequency), '') || ')', '')
                            order by m.medication_name), '[]'::jsonb) into v_meds
    from public.medications m
   where m.client_id = s.client_id and coalesce(m.is_active, true) and not coalesce(m.is_prn, false)
     and (m.end_date is null or m.end_date >= s.shift_date) and (m.start_date is null or m.start_date <= s.shift_date);

  select p.full_name into v_coord
    from public.coordinator_assignments ca join public.profiles p on p.id = ca.user_id
   where ca.client_id = s.client_id and ca.is_active order by ca.created_at limit 1;

  select check_in, check_out into v_att from public.client_attendance
   where shift_id = s.id and employee_id = _session.employee_id order by check_in desc limit 1;

  return jsonb_build_object(
    'id', s.id, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time, 'status', s.status,
    'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
    'funding_tag', public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
    'ref', public._shift_ref(s.id),
    'checked_in_at', v_att.check_in, 'checked_out_at', v_att.check_out,
    'client', jsonb_build_object(
      'name', c.name,
      'first', coalesce(nullif(btrim(c.preferred_name), ''), split_part(btrim(coalesce(c.name, '')), ' ', 1)),
      'address', nullif(concat_ws(', ', nullif(btrim(c.address), ''), nullif(btrim(c.city), '')), ''),
      'address_short', nullif(btrim(c.address), ''),
      'lat', c.latitude, 'lng', c.longitude, 'radius_m', coalesce(c.geofence_radius_meters, 100),
      'about', nullif(concat_ws(' · ',
                 case when c.date_of_birth is not null then extract(year from age(s.shift_date, c.date_of_birth))::int::text end,
                 nullif(btrim(c.primary_disability), ''),
                 case when coalesce(c.segment, 'ndis') = 'ndis' and c.ndis_number_mask is not null then 'NDIS ' || c.ndis_number_mask end,
                 case when c.segment = 'aged_care' and nullif(btrim(c.support_level), '') is not null then btrim(c.support_level) end), ''),
      'about_detail', nullif(concat_ws(' ',
                 case when nullif(btrim(c.primary_language), '') is not null and lower(btrim(c.primary_language)) <> 'english'
                      then 'Speaks ' || btrim(c.primary_language) || ' first' || case when c.requires_interpreter then ' — interpreter required.' else '.' end end,
                 nullif(btrim(c.cultural_considerations), ''),
                 nullif(btrim(c.notes), '')), '')),
    'tasks', v_tasks,
    'medications', v_meds,
    'km_rate', public.ato_km_rate(s.shift_date),
    'schads_level', coalesce(s.schads_level, (select schads_level from public.employees where id = _session.employee_id)),
    'coordinator', v_coord
  );
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_invite_code_issue(_token text, _code_hash text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare i record; v_phone text;
begin
  select * into i from public.worker_mobile_invites
   where invite_token = _token and used_at is null and expires_at > now() limit 1;
  if i.id is null then raise exception 'invalid_or_expired'; end if;
  -- One code a minute at most.
  if i.verify_code_expires_at is not null and i.verify_code_expires_at > now() + interval '9 minutes' then
    raise exception 'code_recently_sent';
  end if;
  select nullif(btrim(phone), '') into v_phone from public.employees where id = i.employee_id;
  if v_phone is null then raise exception 'no_phone'; end if;
  update public.worker_mobile_invites
     set verify_code_hash = _code_hash, verify_code_expires_at = now() + interval '10 minutes', verify_code_attempts = 0
   where id = i.id;
  return v_phone;
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_request_profile_change__pre_br1(_session_token text, _section text, _changes jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_id uuid; v_uid uuid; v_allowed text[]; k text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_allowed := case _section
    when 'bank' then array['bank_bsb', 'bank_account_number', 'bank_account_name']
    when 'super' then array['super_fund_name', 'super_member_number', 'super_usi']
    else null end;
  if v_allowed is null then raise exception 'invalid_section'; end if;
  if _changes is null or jsonb_typeof(_changes) <> 'object' or _changes = '{}'::jsonb then raise exception 'no_changes'; end if;
  for k in select jsonb_object_keys(_changes) loop
    if not (k = any(v_allowed)) then raise exception 'invalid_field:%', k; end if;
  end loop;
  if _section = 'bank' then
    if coalesce(_changes->>'bank_bsb', '') !~ '^\d{3}-?\d{3}$' then raise exception 'invalid_bsb'; end if;
    if coalesce(_changes->>'bank_account_number', '') !~ '^\d{5,10}$' then raise exception 'invalid_account_number'; end if;
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;   -- null for phone-only workers
  -- pcr_notify_admins tells the managers.
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (_session.tenant_id, _session.employee_id, v_uid, _section, _changes, 'pending')
  returning id into v_id;
  return v_id;
end; $function$
;

CREATE OR REPLACE FUNCTION public.worker_mobile_save_onboarding(_session_token text, _full_name text, _date_of_birth date, _email text, _phone text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; e record; v_changes jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  -- Only straight after accepting an invite; later edits go through Profile.
  if not exists (select 1 from public.worker_mobile_invites
                  where employee_id = _session.employee_id and used_at > now() - interval '1 day') then
    raise exception 'onboarding_closed';
  end if;
  if length(btrim(coalesce(_full_name, ''))) < 2 then raise exception 'invalid_name'; end if;
  if coalesce(_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_email'; end if;
  if _date_of_birth is not null and (_date_of_birth > current_date - interval '15 years' or _date_of_birth < date '1900-01-01') then
    raise exception 'invalid_dob';
  end if;
  if nullif(btrim(_phone), '') is not null and regexp_replace(_phone, '\D', '', 'g') !~ '^(0|61)?4\d{8}$' then
    raise exception 'invalid_phone';
  end if;
  select * into e from public.employees where id = _session.employee_id;
  if exists (select 1 from public.employees x where lower(x.email) = lower(btrim(_email)) and x.id <> e.id and x.tenant_id = e.tenant_id) then
    raise exception 'email_in_use';
  end if;
  v_changes := jsonb_strip_nulls(jsonb_build_object(
    'full_name', case when btrim(_full_name) is distinct from e.full_name then btrim(_full_name) end,
    'date_of_birth', case when _date_of_birth is distinct from e.date_of_birth then _date_of_birth end,
    'email', case when lower(btrim(_email)) is distinct from lower(e.email) then btrim(_email) end,
    'phone', case when nullif(btrim(_phone), '') is not null and btrim(_phone) is distinct from e.phone then btrim(_phone) end));
  update public.employees
     set full_name = btrim(_full_name), date_of_birth = coalesce(_date_of_birth, date_of_birth), email = btrim(_email),
         phone = coalesce(nullif(btrim(_phone), ''), phone), updated_at = now()
   where id = e.id;
  if v_changes <> '{}'::jsonb then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (_session.tenant_id, e.user_id, 'worker_onboarding_details', 'employee', e.id,
            jsonb_build_object('full_name', e.full_name, 'date_of_birth', e.date_of_birth, 'email', e.email, 'phone', e.phone),
            v_changes || jsonb_build_object('via', 'worker_mobile'));
  end if;
end; $function$
;


comment on function ai_connection_status() is 'Non-secret status of the caller tenant''s AI connection. Reports whether a key is present, never the key.';
comment on function authorize_shift(uuid,text,boolean,text) is 'The missing F2 RPC: record the coordinator (manager+) and provider (platform_admin) authorization legs on a subcontractor-delivered shift. Both legs → authorized, liability cleared, and a completed shift is billed immediately.';
comment on function clear_ai_connection() is 'Disconnect and DELETE the tenant''s AI connection row, so a disconnected customer''s credential is not retained.';
comment on function compute_fairness_metrics(date,date) is 'Computes affiliated_selection_rate (actual vs the baseline implied by the option mix, in percentage points) and disclosure_compliance per tenant for a period, raising fairness_alerts on breach. Selection-rate breaches require >=5 recorded choices — a tiny sample is not evidence of steering. Defaults to last calendar month.';
comment on function enable_upload_enforcement(text,boolean) is 'Turns on the quarantine read gate for one bucket. Refuses unless a real AV engine has returned a verdict recently, because enforcing with an unconfigured scanner makes every new upload unreadable.';
comment on function funding_period_status(uuid,date) is 'Derives the current funding period''s position from budget_ledger (never a stored balance). Compares funds used against time elapsed and flags burning_fast / exhausted / overspent, because a raw balance looks healthy until the moment it does not.';
comment on function funding_periods_at_risk(date) is 'Every care plan whose current funding period is overspent, exhausted, burning faster than time, or has nothing released. Worst first.';
comment on function get_ai_connection_secret(uuid) is 'Returns the tenant''s decrypted AI credential for an edge function to use. service_role ONLY — revoked from authenticated and anon, and it re-checks the role itself because a SECURITY DEFINER function cannot lean on RLS. Stamps last_used_at.';
comment on function get_sc_audit_queue(boolean) is 'Recommendations flagged for spot audit, with the reason each was sampled. Tenant staff and an ACTIVE auditor may read; the auditor cannot write (auditor_no_* blocks it and record_sc_audit_finding refuses them).';
comment on function get_shifts_awaiting_authorization() is 'Subcontractor-delivered shifts whose SC+PRTCAS authorization is incomplete — the queue behind authorize_shift. Rejected shifts stay visible so a wrong rejection can be re-authorized.';
comment on function group_rollup(uuid,date,date) is 'AGGREGATES ONLY. Returns per-member counts and sums for a group; there is no path here that returns a record from another organisation. Only status=active members contribute, the group owner sees every active member, and a non-owner member sees only its own line so members cannot read each other.';
comment on function has_active_consent(uuid,text,text,text,uuid) is 'Answers "may I disclose THIS to THEM?". A consent whose scope array does not name the category being asked about does NOT cover it — silence is not consent. Tenant-guarded: service_role, or a caller whose tenant owns the client. Any other caller gets false without the table being read, so the function cannot be used as a cross-tenant oracle.';
comment on function invite_tenant_to_group(uuid,text) is 'Invites an organisation to a group. The invitation alone shares nothing — the invited tenant must accept before any of its figures appear in a rollup. Errors are deliberately vague about whether a slug exists, so a group owner cannot enumerate tenants.';
comment on function is_valid_abn(text) is 'ATO modulus-89 ABN checksum. Normalises (digits only) before checking, and refuses a leading zero the ATO never issues. IMMUTABLE so it can back a CHECK constraint. The exact twin of src/lib/abn.ts — change one and you must change the other.';
comment on function location_rollup(date,date) is 'Per-location counts of clients, active staff and shifts for the caller''s tenant, plus an explicit unattributed bucket so unassigned records are visible rather than hidden.';
comment on function lodge_privacy_complaint(uuid,text,text,text,text,boolean,boolean,text,date,text) is 'Public lodgement of a privacy complaint. Executable by anon on purpose — the person whose information was mishandled may not be a user of this system. Returns the reference only, never the row, so nothing about other complaints is readable from the public path.';
comment on function notify_tenant_managers(text,text,text,text) is 'Notify every manager/company_admin/platform_admin of the caller''s tenant. The reliable channel for "something failed and a human must know" — client-side manager lookups see only what RLS shows the caller, which for a worker is nothing.';
comment on function nudge_undeclared_registrations(text) is 'Platform-only: notify company admins of tenants that have never declared a registration for a programme they hold the capability for. Idempotent — skips tenants with an unread nudge already outstanding.';
comment on function record_ai_connection_check(uuid,boolean,text) is 'Records whether a live call through the tenant''s connection succeeded. Only an edge function that actually made the call may set verified_at — a client cannot mark its own connection working.';
comment on function registration_workflow_status() is 'Platform-only health view of the registration workflow: how many rows each official register holds (0 = auto-verification cannot work), each source''s configuration and last ingest result, and the per-program declaration funnel (declared / verified / awaiting / register_review / under umbrella / never declared).';
comment on function review_subcontractor_claim(uuid,text,numeric,numeric,text,text) is 'Authorise/reject a subcontractor mirror-delivery claim. On authorise: pay the subcontractor (flat 18% platform fee, 82% remitted; the recorded fee_tier is descriptive only) and raise the umbrella-side participant invoice, routed from the participant engagement classification as at the service date. NDIA/PRODA claim only when the resolved route is ndia_proda.';
comment on function set_ai_connection(text,text,text,text) is 'Store or update the caller tenant''s bring-your-own-AI connection. Encrypts the key under _pii_key(); an empty key keeps the existing one so endpoint/model can be changed without re-entering the secret. Any change clears verified_at, because the new configuration has not been proven to work.';
comment on function set_provider_register_source(text,text,text,text,boolean) is 'Platform-only: point a program''s official-register ingest at a URL. Refuses to activate a source with an empty URL, since an active-but-empty source is what left provider_register at 0 rows and auto-verification permanently inert.';
comment on function tg_tenants_guard_billing_columns() is 'Blocks client-side writes to tenants.plan / tenants.max_modules — a company_admin could otherwise self-grant the enterprise tier (and the modules its sync trigger enables) for free, because Postgres RLS cannot restrict columns. Permits platform_admin, and permits trusted direct connections (role GUC null/none/postgres/supabase_admin/service_role) so migrations, psql and cron are not blocked. PostgREST always SET ROLEs from the JWT, so an API request can never present role=none.';
