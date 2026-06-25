
UPDATE public.profiles 
SET tenant_id = 'd19b5696-5e36-416c-b77c-e274a69d690c', updated_at = now() 
WHERE id = 'a77cbcc7-5e43-4a10-a274-8ad2b1247c80';

INSERT INTO public.user_roles (user_id, role) 
VALUES ('a77cbcc7-5e43-4a10-a274-8ad2b1247c80', 'company_admin');
