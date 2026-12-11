DROP POLICY IF EXISTS "site_content team read" ON public.site_content;
CREATE POLICY "site_content team read" ON public.site_content FOR SELECT TO authenticated
USING (
  (select private.has_role((select auth.uid()), 'admin'::app_role))
  OR ((select private.has_role((select auth.uid()), 'staff'::app_role)) AND key NOT IN ('kiara_prompt_public','kiara_prompt_internal'))
);