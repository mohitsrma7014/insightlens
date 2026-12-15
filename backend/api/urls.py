from django.urls import path

from . import views

urlpatterns = [
    path("health/", views.health),
    path("datasets/", views.datasets),
    path("datasets/<int:pk>/", views.dataset_detail),
    path("datasets/<int:pk>/report/<str:fmt>/", views.report),
    path("datasets/<int:pk>/<str:kind>/", views.analyze),
]
