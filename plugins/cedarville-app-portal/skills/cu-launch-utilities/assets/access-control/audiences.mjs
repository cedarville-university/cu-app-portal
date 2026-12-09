// Display labels may change; authorization always uses these verified object IDs.
export const TENANT_ID = "81c32413-015d-4ba8-a93b-e1c28e355738";
export const AUDIENCES = Object.freeze([
  { alias: "auth_employee", name: "Employees", description: "All CU employees, including student employees", id: "8226eecd-aa94-4b2a-ba1b-9f5dc735b230" },
  { alias: "auth_staff", name: "Staff", description: "CU staff", id: "428f4827-0bac-492b-b44d-b31b4b41a3ce" },
  { alias: "auth_faculty", name: "Faculty", description: "CU faculty", id: "b9c12b77-70ae-48d1-b65e-5514e2b38743" },
  { alias: "auth_student", name: "Students", description: "CU students", id: "88b3b49d-74c8-4a9e-8aa3-c04543f085b4" },
].map(Object.freeze));
