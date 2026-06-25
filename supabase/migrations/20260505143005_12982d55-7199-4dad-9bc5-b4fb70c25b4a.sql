-- F-019/F-029/F-034: Demo data quality + cancel test tenant deletion
UPDATE public.clients
   SET name = 'Sarah Chen'
 WHERE id = '7abeeea6-95ba-425f-bf7f-d83b3857c78e';

UPDATE public.employees
   SET full_name = 'Kadir Demir'
 WHERE id = 'e23c3d6d-5a96-4ca4-9a82-2c328ee4ec2a';

UPDATE public.employees
   SET department = 'Operations', position = 'Operations Manager'
 WHERE email = 'test@protectorcare.com.au'
   AND (department IS NULL OR department = '' OR position IS NULL OR position = '');

UPDATE public.tenants
   SET deletion_requested_at = NULL,
       deletion_requested_by = NULL,
       org_status = 'active',
       retention_expires_at = NULL,
       archived_at = NULL
 WHERE id = 'd19b5696-5e36-416c-b77c-e274a69d690c';