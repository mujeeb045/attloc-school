-- Old enquiries are removed by the worker's retention job (12 months after last change).
GRANT DELETE ON enquiry, enquiry_child, enquiry_event TO attloc_platform;
